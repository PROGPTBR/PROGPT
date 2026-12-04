alter table public.medico_entradas
  add column anexos_resend jsonb,
  add column anexos_listados boolean not null default false,
  add column remetente_verificado text,
  add column autenticacao_consultada boolean not null default false,
  add column anexos_guardados jsonb not null default '[]'::jsonb,
  add column leitura jsonb,
  add column processar_em timestamptz,
  add column tentativas integer not null default 0;

-- Webhooks e a interface da Área Médica escrevem exclusivamente pelo servidor.
revoke insert, update, delete on public.medico_entradas from public, anon, authenticated;
revoke insert, update, delete on public.medico_cirurgias, public.medico_demonstrativos from public, anon, authenticated;
create index medico_entradas_processamento_idx on public.medico_entradas (processar_em, id)
  where canal = 'email' and tratado_em is null and processar_em is not null;
create index medico_entradas_legadas_idx on public.medico_entradas (recebido_em, id)
  where canal = 'email' and tratado_em is null and processar_em is null and not autenticacao_consultada and leitura is null;

alter table public.medico_config
  add column documentos_auto boolean not null default false,
  add column encaminhadores_documentos text[] not null default '{}' check (cardinality(encaminhadores_documentos) <= 10);

alter table public.medico_cirurgias add column competencia text not null default '';

-- O objeto recebe um caminho antes do I/O. Tentativas canceladas permanecem
-- rastreáveis mesmo quando a entrada desaparece no reset ou no descarte.
create table public.medico_originais_upload (
  caminho text primary key,
  user_id uuid not null,
  entrada_id uuid not null,
  documento_id uuid not null,
  lease timestamptz not null,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  estado text not null default 'pendente' check (estado in ('pendente','gravado','cancelado')),
  descartado_no_reset boolean not null default false,
  limpar_em timestamptz
);
alter table public.medico_originais_upload enable row level security;
revoke all on public.medico_originais_upload from public, anon, authenticated;
grant select, insert, update on public.medico_originais_upload to service_role;
create unique index medico_upload_ativo_idx on public.medico_originais_upload (user_id, documento_id)
  where estado <> 'cancelado';
create index medico_upload_limpeza_idx on public.medico_originais_upload (limpar_em) where limpar_em is not null;
create index medico_upload_descartado_idx on public.medico_originais_upload (user_id, sha256) where descartado_no_reset;
create index medico_upload_reset_idx on public.medico_originais_upload (user_id) where not descartado_no_reset;

create function public.reservar_original_medico(p_user_id uuid, p_entrada_id uuid, p_lease timestamptz, p_id uuid, p_sha256 text)
returns text language plpgsql security invoker set search_path = '' as $$
declare v_caminho text;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 0));
  if not exists (select 1 from public.medico_entradas where id = p_entrada_id and user_id = p_user_id
      and canal = 'email' and tratado_em is null and processar_em = p_lease and p_lease > clock_timestamp()
      for update)
    or exists (select 1 from public.medico_reinicializacoes where user_id = p_user_id
      and status in ('preparando','backup_concluido','limpando_arquivos')) then return null;
  end if;
  if exists (select 1 from public.medico_originais_upload where user_id = p_user_id
      and sha256 = p_sha256 and descartado_no_reset) then
    raise exception 'original_descartado_em_reset' using errcode = 'P0001';
  end if;

  -- Uma nova reserva pode terminar um upload interrompido com o mesmo conteúdo.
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

-- O reset inclui os objetos já registrados no backup antigo. Para os uploads
-- ainda pendentes, cancela suas reservas dentro da mesma transação do reset.
create function public.cancelar_uploads_no_reset_medico()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  update public.medico_originais_upload set estado = 'cancelado',
    limpar_em = greatest(limpar_em, clock_timestamp() + interval '1 hour')
    where user_id = new.user_id and estado = 'pendente';
  return new;
end;
$$;
create trigger medico_cancelar_uploads_no_reset after insert on public.medico_reinicializacoes
  for each row execute function public.cancelar_uploads_no_reset_medico();

create function public.marcar_originais_descartados_no_reset()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  update public.medico_originais_upload set descartado_no_reset = true
    where user_id = new.user_id and not descartado_no_reset;
  return new;
end;
$$;
create trigger medico_marcar_originais_descartados after update of status on public.medico_reinicializacoes
  for each row when (old.status = 'backup_concluido' and new.status = 'limpando_arquivos')
  execute function public.marcar_originais_descartados_no_reset();

create function public.cancelar_upload_original_excluido()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  update public.medico_originais_upload set estado = 'cancelado', limpar_em = clock_timestamp() + interval '1 hour'
    where user_id = old.user_id and caminho = old.caminho;
  return old;
end;
$$;
create trigger medico_cancelar_upload_original_excluido after delete on public.medico_documentos
  for each row execute function public.cancelar_upload_original_excluido();

create function public.reservar_limpeza_originais_medicos()
returns table (caminho text, reserva timestamptz) language sql security invoker set search_path = '' as $$
  with lote as (
    select u.caminho from public.medico_originais_upload u
    where u.limpar_em <= now() and u.estado in ('pendente','cancelado')
    order by u.limpar_em, u.caminho limit 30 for update skip locked
  ), reservados as (
    update public.medico_originais_upload u set estado = 'cancelado', limpar_em = now() + interval '15 minutes'
      from lote where u.caminho = lote.caminho
    returning u.caminho, u.limpar_em
  )
  select r.caminho, r.limpar_em from reservados r;
$$;

revoke execute on function public.reservar_original_medico(uuid, uuid, timestamptz, uuid, text),
  public.cancelar_uploads_no_reset_medico(), public.cancelar_upload_original_excluido(),
  public.marcar_originais_descartados_no_reset(),
  public.reservar_limpeza_originais_medicos() from public, anon, authenticated;
grant execute on function public.reservar_original_medico(uuid, uuid, timestamptz, uuid, text),
  public.cancelar_uploads_no_reset_medico(), public.cancelar_upload_original_excluido(),
  public.marcar_originais_descartados_no_reset(),
  public.reservar_limpeza_originais_medicos() to service_role;

create function public.registrar_original_medico(
  p_user_id uuid, p_entrada_id uuid, p_lease timestamptz, p_anexo jsonb,
  p_caminho text, p_mime text, p_tamanho integer
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  v_anexos jsonb;
  v_id uuid := (p_anexo->>'id')::uuid;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 0));
  select anexos_guardados into v_anexos from public.medico_entradas
    where id = p_entrada_id and user_id = p_user_id and canal = 'email'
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
    values (v_id, p_user_id, 'outro', p_anexo->>'nome', p_mime, p_tamanho, p_caminho)
    on conflict (id) do nothing;
  if not exists (select 1 from public.medico_documentos where id = v_id and user_id = p_user_id and caminho = p_caminho) then
    raise exception 'documento_invalido' using errcode = '22023';
  end if;
  if not v_anexos @> jsonb_build_array(jsonb_build_object('id', v_id)) then
    update public.medico_entradas set anexos_guardados = v_anexos || jsonb_build_array(p_anexo)
      where id = p_entrada_id and user_id = p_user_id;
  end if;
  return true;
end;
$$;
revoke execute on function public.registrar_original_medico(uuid, uuid, timestamptz, jsonb, text, text, integer) from public, anon, authenticated;
grant execute on function public.registrar_original_medico(uuid, uuid, timestamptz, jsonb, text, text, integer) to service_role;

-- Guias diferentes distinguem atos legítimos. Na ausência de guia, um
-- horário, atendimento, TUSS ou papel explicitamente diferente também pode
-- distingui-los. Campo ausente nunca é evidência de que são dois atos.
create function public.candidatas_cirurgia_medica(p_user_id uuid, p_hospital uuid, p_item jsonb)
returns setof public.medico_cirurgias language sql stable security invoker set search_path = '' as $$
  select c.* from public.medico_cirurgias c
  where c.user_id = p_user_id and c.hospital_id = p_hospital and not c.exemplo
  and (
    (trim(c.registro) <> '' and lower(trim(c.registro)) = lower(trim(p_item->>'registro'))
      and (c.data <> (p_item->>'data')::date or lower(trim(c.paciente)) <> lower(trim(p_item->>'paciente'))
        or lower(trim(c.procedimento)) = lower(trim(coalesce(p_item->>'procedimento','')))
        or trim(c.procedimento) = '' or trim(coalesce(p_item->>'procedimento','')) = ''))
    or (
      c.data = (p_item->>'data')::date
      and lower(trim(c.paciente)) = lower(trim(p_item->>'paciente'))
      and (lower(trim(c.procedimento)) = lower(trim(coalesce(p_item->>'procedimento','')))
        or trim(c.procedimento) = '' or trim(coalesce(p_item->>'procedimento','')) = '')
    )
  ) and not exists (
    select 1 from (values
      (c.registro,p_item->>'registro'), (c.hora,p_item->>'hora'), (c.funcao,p_item->>'funcao'),
      (c.atendimento,p_item->>'atendimento'), (c.tuss,p_item->>'tuss')
    ) as campos(a,b)
    where nullif(trim(a),'') is not null and nullif(trim(b),'') is not null
      and lower(trim(a)) <> lower(trim(b))
  );
$$;

create function public.cadastrar_cirurgias_medicas(p_user_id uuid, p_linhas jsonb)
returns setof public.medico_cirurgias language plpgsql security invoker set search_path = '' as $$
declare
  v_item jsonb;
  v_linha public.medico_cirurgias%rowtype;
  v_nova public.medico_cirurgias%rowtype;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 0));
  if coalesce(jsonb_array_length(p_linhas),0) not between 1 and 200 then
    raise exception 'linha_invalida' using errcode = '22023';
  end if;
  for v_item in select value from jsonb_array_elements(p_linhas) loop
    v_linha := jsonb_populate_record(null::public.medico_cirurgias, v_item);
    if not exists (select 1 from public.medico_hospitais where id = v_linha.hospital_id and user_id = p_user_id) then
      raise exception 'hospital_invalido' using errcode = '22023';
    end if;
    if v_linha.data is null or nullif(trim(v_linha.paciente),'') is null
      or lower(trim(v_linha.paciente)) in ('null','nulo','none','undefined')
      or (v_linha.valor is not null and (v_linha.valor not between 0 and 10000000
        or (v_item->>'valor')::numeric <> v_linha.valor)) then
      raise exception 'linha_invalida' using errcode = '22023';
    end if;
    if exists (select 1 from public.candidatas_cirurgia_medica(p_user_id, v_linha.hospital_id, v_item)) then
      raise exception 'cirurgia_em_conferencia' using errcode = 'P0001';
    end if;
    insert into public.medico_cirurgias (user_id,hospital_id,data,paciente,procedimento,convenio,valor,origem,
      competencia,funcao,registro,atendimento,carteirinha,senha,tuss,hora,confirmar,observacao)
    values (p_user_id,v_linha.hospital_id,v_linha.data,v_linha.paciente,coalesce(v_linha.procedimento,''),
      coalesce(v_linha.convenio,''),v_linha.valor,coalesce(v_linha.origem,'manual'),
      coalesce(v_linha.competencia,''),coalesce(v_linha.funcao,''),coalesce(v_linha.registro,''),
      coalesce(v_linha.atendimento,''),coalesce(v_linha.carteirinha,''),coalesce(v_linha.senha,''),
      coalesce(v_linha.tuss,''),coalesce(v_linha.hora,''),coalesce(v_linha.confirmar,false),coalesce(v_linha.observacao,''))
      returning * into v_nova;
    return next v_nova;
  end loop;
end;
$$;

create function public.cadastrar_cobranca_direta_medica(p_user_id uuid, p_item jsonb)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  v_cirurgia public.medico_cirurgias%rowtype;
  v_demonstrativo uuid;
begin
  if (p_item->>'valor')::numeric is null or (p_item->>'valor')::numeric <= 0 then
    raise exception 'linha_invalida' using errcode = '22023';
  end if;
  select * into v_cirurgia from public.cadastrar_cirurgias_medicas(p_user_id,
    jsonb_build_array(p_item || jsonb_build_object('convenio','Particular','origem','manual')));
  insert into public.medico_demonstrativos(user_id,hospital_id,tipo,referencia,recebido_em,valor_total,itens,
    pagador_nome,pagador_documento,pagador_contato)
    values (p_user_id,v_cirurgia.hospital_id,'direto',v_cirurgia.paciente,v_cirurgia.data,v_cirurgia.valor,
      jsonb_build_array(jsonb_build_object('cirurgia_id',v_cirurgia.id,'paciente',v_cirurgia.paciente,'data',v_cirurgia.data,
        'procedimento',v_cirurgia.procedimento,'convenio','Particular','valor',v_cirurgia.valor)),
      coalesce(nullif(p_item->>'pagador_nome',''),v_cirurgia.paciente),coalesce(p_item->>'pagador_documento',''),coalesce(p_item->>'pagador_contato',''))
    returning id into v_demonstrativo;
  update public.medico_cirurgias set demonstrativo_id = v_demonstrativo where user_id = p_user_id and id = v_cirurgia.id;
  return v_demonstrativo;
end;
$$;

revoke execute on function public.candidatas_cirurgia_medica(uuid,uuid,jsonb),
  public.cadastrar_cirurgias_medicas(uuid,jsonb), public.cadastrar_cobranca_direta_medica(uuid,jsonb)
  from public, anon, authenticated;
grant execute on function public.candidatas_cirurgia_medica(uuid,uuid,jsonb),
  public.cadastrar_cirurgias_medicas(uuid,jsonb), public.cadastrar_cobranca_direta_medica(uuid,jsonb)
  to service_role;

-- Aplicar a leitura e consumir a entrada é uma única transação. Usar o mesmo
-- lock do reset evita aplicar uma leitura de uma entrada que já foi apagada.
create function public.aplicar_documento_medico(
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
    where id = p_entrada_id and user_id = p_user_id and canal = 'email'
      and tratado_em is null and processar_em = p_lease and p_lease > clock_timestamp() for update;
  if not found then return false; end if;
  perform 1 from public.medico_automacao_config
    where user_id = p_user_id and estado = 'ativa' for update;
  if not found then raise exception 'automacao_inativa' using errcode = 'P0001'; end if;
  select encaminhadores_documentos into v_encaminhadores from public.medico_config
    where user_id = p_user_id and documentos_auto for update;
  if not found then raise exception 'documentos_desativados' using errcode = 'P0001'; end if;
  if v_entrada.remetente_verificado is null or not v_entrada.autenticacao_consultada then
    raise exception 'remetente_nao_autorizado' using errcode = 'P0001';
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
    if not (v_entrada.remetente_verificado = any(v_encaminhadores))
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
          user_id, hospital_id, competencia, data, paciente, procedimento, registro, convenio, valor
        ) values (
          p_user_id, v_linha.hospital_id, coalesce(v_linha.competencia,''), v_linha.data,
          v_linha.paciente, v_linha.procedimento, coalesce(v_linha.registro,''), coalesce(v_linha.convenio,''), v_linha.previsto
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
  end if;
  update public.medico_entradas set tratado_em = now(), processar_em = null, leitura = p_leitura
    where id = p_entrada_id and user_id = p_user_id;
  return true;
end;
$$;

revoke execute on function public.aplicar_documento_medico(uuid, uuid, timestamptz, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.aplicar_documento_medico(uuid, uuid, timestamptz, jsonb, jsonb) to service_role;

-- A confirmação humana usa o mesmo lock da rodada e consome o e-mail
-- junto do demonstrativo, evitando a gravação pela segunda via.
create function public.confirmar_demonstrativo_medico(
  p_user_id uuid, p_hospital_id uuid, p_entrada_id uuid, p_referencia text,
  p_recebido_em date, p_total numeric, p_itens jsonb, p_criar_faltantes boolean
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  v_entrada public.medico_entradas%rowtype;
  v_item jsonb;
  v_itens jsonb := '[]';
  v_demonstrativo uuid := gen_random_uuid();
  v_cirurgia uuid;
  v_usadas uuid[] := '{}';
  v_criadas integer := 0;
  v_ids uuid[];
  v_total numeric;
  v_ja_cobradas integer;
  v_cobradas_casadas integer := 0;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 0));
  if not exists (select 1 from public.medico_hospitais where id = p_hospital_id and user_id = p_user_id)
    or coalesce(jsonb_array_length(p_itens), 0) not between 1 and 300 then
    raise exception 'demonstrativo_invalido' using errcode = '22023';
  end if;
  if p_entrada_id is not null then
    select * into v_entrada from public.medico_entradas where id = p_entrada_id and user_id = p_user_id
      and canal = 'email' and tratado_em is null and processar_em is null for update;
    if not found or (v_entrada.leitura is not null and coalesce(v_entrada.leitura->>'tipo', '') not in ('autorizacao', 'complementar')) then
      raise exception 'entrada_indisponivel' using errcode = 'P0001';
    end if;
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_itens) i
    group by i->>'data', lower(trim(i->>'paciente')), lower(trim(i->>'procedimento')), lower(trim(coalesce(i->>'registro', '')))
    having count(*) > 1
  ) then raise exception 'linha_duplicada' using errcode = 'P0001'; end if;
  if exists (
    select 1 from jsonb_array_elements(p_itens) i
    where (i->>'valor')::numeric is null or (i->>'valor')::numeric not between 0 and 10000000
      or (i->>'valor')::numeric <> round((i->>'valor')::numeric,2)
  ) then raise exception 'linha_invalida' using errcode = '22023'; end if;
  select sum((i->>'valor')::numeric) into v_total from jsonb_array_elements(p_itens) i;
  if p_total is null or p_total <> v_total or v_total > 100000000 then
    raise exception 'total_inconsistente' using errcode = '22023';
  end if;

  -- Compare os itens sem metadados de conciliação. Isso inclui o caso
  -- de reenviar um demonstrativo manual que ainda não tinha cirurgias ligadas.
  if exists (
    select 1 from public.medico_demonstrativos d
    where d.user_id = p_user_id and d.hospital_id = p_hospital_id and d.tipo = 'hospital'
      and jsonb_array_length(d.itens) = jsonb_array_length(p_itens)
      and (select array_agg(k order by k) from (
        select jsonb_build_array(i->>'data',lower(trim(i->>'paciente')),lower(trim(i->>'procedimento')),
          lower(trim(coalesce(i->>'registro',''))),(i->>'valor')::numeric) as k from jsonb_array_elements(d.itens) i
      ) anterior)
        = (select array_agg(k order by k) from (
          select jsonb_build_array(i->>'data',lower(trim(i->>'paciente')),lower(trim(i->>'procedimento')),
            lower(trim(coalesce(i->>'registro',''))),(i->>'valor')::numeric) as k from jsonb_array_elements(p_itens) i
        ) recebido)
  ) then raise exception 'demonstrativo_duplicado' using errcode = 'P0001'; end if;

  select count(*) into v_ja_cobradas from public.medico_cirurgias where user_id = p_user_id
    and hospital_id = p_hospital_id and demonstrativo_id is null and jsonb_array_length(cobrancas) > 0 and not exemplo;
  insert into public.medico_demonstrativos (id, user_id, hospital_id, referencia, recebido_em, valor_total)
    values (v_demonstrativo, p_user_id, p_hospital_id, p_referencia, p_recebido_em, v_total);
  for v_item in select value from jsonb_array_elements(p_itens) loop
    if nullif(trim(v_item->>'paciente'), '') is null or lower(trim(v_item->>'paciente')) in ('null', 'nulo', 'none', 'undefined')
      or nullif(trim(v_item->>'procedimento'), '') is null or (v_item->>'data')::date is null
      or (v_item->>'valor')::numeric is null or (v_item->>'valor')::numeric not between 0 and 10000000 then
      raise exception 'linha_invalida' using errcode = '22023';
    end if;
    v_cirurgia := (v_item->>'cirurgia_id')::uuid;
    select array(select c.id from public.medico_cirurgias c
      where c.id in (select id from public.candidatas_cirurgia_medica(p_user_id, p_hospital_id, v_item))
      order by c.id limit 2 for update of c) into v_ids;
    if cardinality(v_ids) > 1 or (v_cirurgia is not null and v_cirurgia is distinct from v_ids[1]) then
      raise exception 'cirurgia_nao_corresponde' using errcode = 'P0001';
    end if;
    v_cirurgia := v_ids[1];
    if v_cirurgia is not null then
      if v_cirurgia = any(v_usadas) then raise exception 'cirurgia_duplicada' using errcode = 'P0001'; end if;
      if exists (select 1 from public.medico_cirurgias c where id = v_cirurgia and user_id = p_user_id
        and (c.data <> (v_item->>'data')::date or lower(trim(c.paciente)) <> lower(trim(v_item->>'paciente'))
          or (trim(c.procedimento) <> '' and lower(trim(c.procedimento)) <> lower(trim(v_item->>'procedimento')))
          or (trim(c.registro) <> '' and nullif(trim(v_item->>'registro'),'') is not null
            and lower(trim(c.registro)) <> lower(trim(v_item->>'registro'))))) then
        raise exception 'cirurgia_nao_corresponde' using errcode = 'P0001';
      end if;
      update public.medico_cirurgias set demonstrativo_id = v_demonstrativo
        where id = v_cirurgia and user_id = p_user_id and hospital_id = p_hospital_id and demonstrativo_id is null;
      if not found then raise exception 'cirurgia_indisponivel' using errcode = 'P0001'; end if;
      v_usadas := array_append(v_usadas, v_cirurgia);
      if exists (select 1 from public.medico_cirurgias where id = v_cirurgia and user_id = p_user_id
          and jsonb_array_length(cobrancas) > 0) then v_cobradas_casadas := v_cobradas_casadas + 1; end if;
    elsif p_criar_faltantes then
      select c.id into v_cirurgia from public.cadastrar_cirurgias_medicas(p_user_id, jsonb_build_array(
        (v_item - 'valor') || jsonb_build_object('hospital_id',p_hospital_id,'origem','demonstrativo')
      )) c;
      update public.medico_cirurgias set demonstrativo_id = v_demonstrativo where id = v_cirurgia and user_id = p_user_id;
      v_criadas := v_criadas + 1;
    end if;
    v_itens := v_itens || jsonb_build_array(v_item || jsonb_build_object('cirurgia_id', v_cirurgia));
  end loop;
  update public.medico_demonstrativos set itens = v_itens where id = v_demonstrativo and user_id = p_user_id;
  if p_entrada_id is not null then
    update public.medico_entradas set tratado_em = now() where id = p_entrada_id and user_id = p_user_id;
    update public.medico_documentos set demonstrativo_id = v_demonstrativo, tipo = 'demonstrativo'
      where user_id = p_user_id and id::text in (
        select a->>'id' from jsonb_array_elements(v_entrada.anexos_guardados) as a
          where a->>'tipo' in ('autorizacao', 'complementar')
      );
  end if;
  return jsonb_build_object('id', v_demonstrativo, 'criadas', v_criadas, 'casadas',cardinality(v_usadas),
    'cobradas_pagas',v_cobradas_casadas,'cobradas_pendentes',v_ja_cobradas-v_cobradas_casadas);
end;
$$;
revoke execute on function public.confirmar_demonstrativo_medico(uuid, uuid, uuid, text, date, numeric, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.confirmar_demonstrativo_medico(uuid, uuid, uuid, text, date, numeric, jsonb, boolean) to service_role;
