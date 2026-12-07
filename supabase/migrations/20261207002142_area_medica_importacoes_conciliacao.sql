-- Upload direto de documentos médicos. Reutiliza medico_entradas, Storage e a
-- mesma RPC transacional do recebimento por e-mail; o canal define apenas a
-- autenticação da origem, nunca as regras clínicas/financeiras.

alter table public.medico_entradas drop constraint if exists medico_entradas_canal_check;
alter table public.medico_entradas
  add constraint medico_entradas_canal_check check (canal in ('whatsapp', 'email', 'upload')),
  add column if not exists contexto jsonb;

alter table public.medico_entradas drop constraint if exists medico_entradas_contexto_check;
alter table public.medico_entradas add constraint medico_entradas_contexto_check check (
  canal <> 'upload' or (
    contexto is not null and jsonb_typeof(contexto) = 'object'
    and coalesce(contexto->>'tipo', '') in ('cirurgias', 'demonstrativo')
    and coalesce(contexto->>'hospital_id', '') ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    and length(coalesce(contexto->>'competencia', '')) between 1 and 120
    and reinicializacao_id is null
  )
);
create index if not exists medico_entradas_upload_historico_idx
  on public.medico_entradas (user_id, recebido_em desc) where canal = 'upload';

alter table public.medico_cirurgias drop constraint if exists medico_cirurgias_origem_check;
alter table public.medico_cirurgias
  add constraint medico_cirurgias_origem_check check (origem in ('manual', 'whatsapp', 'demonstrativo', 'upload'));

-- A reserva é gravada antes do I/O. O reset já cancela essas reservas e a
-- limpeza existente remove objetos que cheguem atrasados, inclusive uploads diretos.
create or replace function public.reservar_original_medico(
  p_user_id uuid, p_entrada_id uuid, p_lease timestamptz, p_id uuid, p_sha256 text
) returns text language plpgsql security invoker set search_path = '' as $$
declare v_caminho text;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 0));
  if not exists (select 1 from public.medico_entradas where id = p_entrada_id and user_id = p_user_id
      and (canal = 'email' or (canal = 'upload' and origem_id = 'sha256:' || p_sha256))
      and tratado_em is null and processar_em = p_lease and p_lease > clock_timestamp()
      for update)
    or exists (select 1 from public.medico_reinicializacoes where user_id = p_user_id
      and status in ('preparando','backup_concluido','limpando_arquivos')) then return null;
  end if;
  if exists (select 1 from public.medico_originais_upload where user_id = p_user_id
      and sha256 = p_sha256 and descartado_no_reset) then
    raise exception 'original_descartado_em_reset' using errcode = 'P0001';
  end if;

  update public.medico_originais_upload
    set lease = p_lease, limpar_em = p_lease + interval '1 hour'
    where user_id = p_user_id and entrada_id = p_entrada_id and documento_id = p_id
      and estado = 'pendente' and sha256 = p_sha256 returning caminho into v_caminho;
  if found then return v_caminho; end if;
  if exists (select 1 from public.medico_originais_upload where user_id = p_user_id and documento_id = p_id
      and estado <> 'cancelado') then return null; end if;
  v_caminho := p_user_id::text || '/inbound/' || p_id::text || '-' || gen_random_uuid()::text;
  insert into public.medico_originais_upload (caminho, user_id, entrada_id, documento_id, lease, sha256, limpar_em)
    values (v_caminho, p_user_id, p_entrada_id, p_id, p_lease, p_sha256, p_lease + interval '1 hour');
  return v_caminho;
end;
$$;

create or replace function public.registrar_original_medico(
  p_user_id uuid, p_entrada_id uuid, p_lease timestamptz, p_anexo jsonb,
  p_caminho text, p_mime text, p_tamanho integer
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  v_entrada public.medico_entradas%rowtype;
  v_id uuid := (p_anexo->>'id')::uuid;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 0));
  select * into v_entrada from public.medico_entradas
    where id = p_entrada_id and user_id = p_user_id and canal in ('email', 'upload')
      and tratado_em is null and processar_em = p_lease and p_lease > clock_timestamp() for update;
  if not found then return false; end if;
  update public.medico_originais_upload set estado = 'gravado', limpar_em = null
    where caminho = p_caminho and user_id = p_user_id and entrada_id = p_entrada_id
      and documento_id = v_id and lease = p_lease and estado = 'pendente';
  if not found then
    return exists (select 1 from public.medico_originais_upload where caminho = p_caminho and user_id = p_user_id
        and entrada_id = p_entrada_id and documento_id = v_id and lease = p_lease and estado = 'gravado')
      and exists (select 1 from public.medico_documentos where id = v_id and user_id = p_user_id and caminho = p_caminho);
  end if;
  insert into public.medico_documentos (id, user_id, tipo, nome, mime, tamanho, caminho)
    values (v_id, p_user_id, case when v_entrada.canal = 'upload' then v_entrada.contexto->>'tipo' else 'outro' end,
      p_anexo->>'nome', p_mime, p_tamanho, p_caminho)
    on conflict (id) do nothing;
  if not exists (select 1 from public.medico_documentos where id = v_id and user_id = p_user_id and caminho = p_caminho) then
    raise exception 'documento_invalido' using errcode = '22023';
  end if;
  if not v_entrada.anexos_guardados @> jsonb_build_array(jsonb_build_object('id', v_id)) then
    update public.medico_entradas set anexos_guardados = v_entrada.anexos_guardados || jsonb_build_array(p_anexo),
      processar_em = case when v_entrada.canal = 'upload' then null else p_lease end
      where id = p_entrada_id and user_id = p_user_id;
  end if;
  return true;
end;
$$;

create or replace function public.aplicar_documento_medico(
  p_user_id uuid, p_entrada_id uuid, p_lease timestamptz, p_leitura jsonb, p_linhas jsonb
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  v_entrada public.medico_entradas%rowtype;
  v_tipo text := p_leitura->>'tipo';
  v_linha record;
  v_ids uuid[];
  v_usadas uuid[] := '{}';
  v_itens jsonb := '[]';
  v_total numeric := 0;
  v_id uuid;
  v_hospital uuid;
  v_referencia text;
  v_encaminhadores text[];
  v_email_hospital text;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 0));
  select * into v_entrada from public.medico_entradas
    where id = p_entrada_id and user_id = p_user_id and canal in ('email', 'upload')
      and tratado_em is null and processar_em = p_lease and p_lease > clock_timestamp() for update;
  if not found then return false; end if;

  -- E-mail mantém todas as barreiras homologadas. Upload direto é autorizado
  -- pela sessão no servidor e pela propriedade da entrada/hospital.
  if v_entrada.canal = 'email' then
    perform 1 from public.medico_automacao_config
      where user_id = p_user_id and estado = 'ativa' for update;
    if not found then raise exception 'automacao_inativa' using errcode = 'P0001'; end if;
    select encaminhadores_documentos into v_encaminhadores from public.medico_config
      where user_id = p_user_id and documentos_auto for update;
    if not found then raise exception 'documentos_desativados' using errcode = 'P0001'; end if;
    if v_entrada.remetente_verificado is null or not v_entrada.autenticacao_consultada then
      raise exception 'remetente_nao_autorizado' using errcode = 'P0001';
    end if;
  else
    if p_leitura is distinct from v_entrada.leitura
      or (v_entrada.contexto->>'tipo' = 'cirurgias') is distinct from (v_tipo = 'cirurgias') then
      raise exception 'documento_invalido' using errcode = '22023';
    end if;
    perform 1 from public.medico_documentos d where d.user_id = p_user_id
      and d.id::text = v_entrada.anexos_guardados->0->>'id' for share;
    if not found then raise exception 'documento_invalido' using errcode = '22023'; end if;
  end if;

  if v_tipo is null or v_tipo not in ('cirurgias', 'autorizacao', 'complementar')
    or coalesce(jsonb_array_length(p_linhas), 0) not between 1 and 300 then
    raise exception 'documento_invalido' using errcode = '22023';
  end if;

  for v_linha in select * from jsonb_to_recordset(p_linhas) as l(
    hospital_id uuid, competencia text, paciente text, data date,
    procedimento text, registro text, convenio text, previsto numeric, autorizado numeric, pago numeric
  ) loop
    if v_linha.data is null or v_linha.data > (now() at time zone 'America/Sao_Paulo')::date
      or nullif(trim(v_linha.paciente), '') is null
      or lower(trim(v_linha.paciente)) in ('null', 'nulo', 'undefined', 'none')
      or nullif(trim(v_linha.procedimento), '') is null
      or (v_linha.previsto is not null and (v_linha.previsto not between 0 and 10000000 or v_linha.previsto <> round(v_linha.previsto,2)))
      or (v_linha.autorizado is not null and (v_linha.autorizado not between 0 and 10000000 or v_linha.autorizado <> round(v_linha.autorizado,2)))
      or v_linha.pago is not null
      or (v_tipo = 'cirurgias' and (v_linha.previsto is null or v_linha.autorizado is not null))
      or (v_tipo <> 'cirurgias' and (v_linha.autorizado is null or nullif(trim(v_linha.competencia),'') is null)) then
      raise exception 'linha_invalida' using errcode = '22023';
    end if;
    select lower(trim(h.email)) into v_email_hospital from public.medico_hospitais h
      where h.id = v_linha.hospital_id and h.user_id = p_user_id and not h.exemplo for share;
    if not found then raise exception 'linha_invalida' using errcode = '22023'; end if;
    if v_entrada.canal = 'upload' and v_linha.hospital_id is distinct from (v_entrada.contexto->>'hospital_id')::uuid then
      raise exception 'linha_invalida' using errcode = '22023';
    end if;
    if v_entrada.canal = 'email' and not (v_entrada.remetente_verificado = any(v_encaminhadores))
      and v_email_hospital is distinct from v_entrada.remetente_verificado then
      raise exception 'remetente_nao_autorizado' using errcode = 'P0001';
    end if;
    select array(select c.id from public.medico_cirurgias c
      where c.id in (select id from public.candidatas_cirurgia_medica(p_user_id, v_linha.hospital_id, to_jsonb(v_linha)))
      order by c.id limit 2 for update of c) into v_ids;
    if cardinality(v_ids) > 1 then
      raise exception 'conferencia_necessaria' using errcode = 'P0001';
    end if;
    if v_tipo = 'cirurgias' then
      if cardinality(v_ids) = 0 then
        insert into public.medico_cirurgias (
          user_id, hospital_id, competencia, data, paciente, procedimento, registro, convenio, valor, origem
        ) values (
          p_user_id, v_linha.hospital_id, coalesce(v_linha.competencia,''), v_linha.data,
          v_linha.paciente, v_linha.procedimento, coalesce(v_linha.registro,''), coalesce(v_linha.convenio,''),
          v_linha.previsto, case when v_entrada.canal = 'upload' then 'upload' else 'manual' end
        ) returning id into v_id;
      else
        v_id := v_ids[1];
      end if;
    else
      if cardinality(v_ids) <> 1 or v_linha.autorizado is null or v_linha.competencia = '' then
        raise exception 'conferencia_necessaria' using errcode = 'P0001';
      end if;
      v_id := v_ids[1];
      if v_hospital is null then
        v_hospital := v_linha.hospital_id;
        v_referencia := v_linha.competencia;
      end if;
      if v_hospital <> v_linha.hospital_id or v_referencia <> v_linha.competencia
        or exists (select 1 from public.medico_cirurgias c where c.id = v_id
          and c.demonstrativo_id is not null) then
        raise exception 'conferencia_necessaria' using errcode = 'P0001';
      end if;
      v_total := v_total + v_linha.autorizado;
      v_itens := v_itens || jsonb_build_array(jsonb_build_object(
        'cirurgia_id', v_id, 'data', v_linha.data, 'paciente', v_linha.paciente,
        'procedimento', v_linha.procedimento, 'registro', v_linha.registro,
        'convenio', v_linha.convenio, 'valor', v_linha.autorizado
      ));
    end if;
    if v_id = any(v_usadas) or exists (
      select 1 from public.medico_cirurgias c where c.id = v_id and (
        c.data <> v_linha.data or lower(trim(c.paciente)) <> lower(trim(v_linha.paciente))
        or lower(trim(c.procedimento)) <> lower(trim(v_linha.procedimento))
        or (v_linha.registro <> '' and c.registro <> '' and lower(trim(c.registro)) <> lower(trim(v_linha.registro)))
        or (v_tipo = 'cirurgias' and c.valor is not null and v_linha.previsto is not null and c.valor <> v_linha.previsto)
      )) then
      raise exception 'conferencia_necessaria' using errcode = 'P0001';
    end if;
    v_usadas := array_append(v_usadas, v_id);
  end loop;

  if v_tipo <> 'cirurgias' then
    insert into public.medico_demonstrativos (user_id, hospital_id, referencia, recebido_em, valor_total, itens)
    values (p_user_id, v_hospital, v_referencia, (v_entrada.recebido_em at time zone 'America/Sao_Paulo')::date, v_total, v_itens)
    returning id into v_id;
    update public.medico_cirurgias set demonstrativo_id = v_id
      where user_id = p_user_id and id = any(v_usadas);
    update public.medico_documentos set demonstrativo_id = v_id, tipo = 'demonstrativo'
      where user_id = p_user_id and id::text in (
        select a->>'id' from jsonb_array_elements(v_entrada.anexos_guardados) as a
          where a->>'tipo' in ('autorizacao', 'complementar')
      );
  else
    update public.medico_documentos set tipo = 'cirurgias'
      where user_id = p_user_id and id::text in (
        select a->>'id' from jsonb_array_elements(v_entrada.anexos_guardados) as a
      );
  end if;
  update public.medico_entradas set tratado_em = now(), processar_em = null, leitura = p_leitura
    where id = p_entrada_id and user_id = p_user_id;
  return true;
end;
$$;

revoke execute on function public.aplicar_documento_medico(uuid, uuid, timestamptz, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.aplicar_documento_medico(uuid, uuid, timestamptz, jsonb, jsonb)
  to service_role;

revoke execute on function public.reservar_original_medico(uuid, uuid, timestamptz, uuid, text),
  public.registrar_original_medico(uuid, uuid, timestamptz, jsonb, text, text, integer) from public, anon, authenticated;
grant execute on function public.reservar_original_medico(uuid, uuid, timestamptz, uuid, text),
  public.registrar_original_medico(uuid, uuid, timestamptz, jsonb, text, text, integer) to service_role;
