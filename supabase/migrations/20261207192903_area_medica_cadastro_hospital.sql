alter table public.medico_hospitais
  add column cnpj text not null default '' check (cnpj = '' or cnpj ~ '^[0-9]{14}$'),
  add column razao_social text not null default '',
  add column emails_demonstrativos text[] not null default '{}',
  add column email_notas text not null default '',
  add column email_cobrancas text not null default '',
  add column email_financeiro text not null default '';

create unique index medico_hospitais_cnpj_idx on public.medico_hospitais(user_id, cnpj)
  where cnpj <> '' and not exemplo;

create function public.normalizar_nome_hospital(nome text) returns text
language sql immutable strict security invoker set search_path = '' as $$
  select trim(regexp_replace(
    translate(lower(nome), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc'),
    '[^a-z0-9]+', ' ', 'g'));
$$;
create index medico_hospitais_nome_normalizado_idx
  on public.medico_hospitais(user_id, public.normalizar_nome_hospital(nome)) where not exemplo;

-- Cadastros antigos permanecem com seus IDs e referências. Dois hospitais
-- homônimos podem coexistir quando identificados por CNPJs distintos.
create function public.evitar_hospital_medico_duplicado() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if new.exemplo then return new; end if;
  if tg_op = 'UPDATE' and (new.user_id, new.nome, new.cnpj, new.exemplo)
    is not distinct from (old.user_id, old.nome, old.cnpj, old.exemplo) then return new; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(new.user_id::text, 0));
  if exists (select 1 from public.medico_hospitais h
    where h.user_id = new.user_id and h.id <> new.id and not h.exemplo
      and public.normalizar_nome_hospital(h.nome) = public.normalizar_nome_hospital(new.nome)
      and (new.cnpj = '' or h.cnpj = '')) then
    raise exception 'hospital_medico_duplicado' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
create trigger medico_hospital_unico before insert or update on public.medico_hospitais
  for each row execute function public.evitar_hospital_medico_duplicado();

-- Autoriza cada origem cadastrada e mantém a conferência dentro da transação.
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
  v_emails_hospital text[];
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
    select array_append(h.emails_demonstrativos, lower(trim(h.email))) into v_emails_hospital from public.medico_hospitais h
      where h.id = v_linha.hospital_id and h.user_id = p_user_id and not h.exemplo for share;
    if not found then raise exception 'linha_invalida' using errcode = '22023'; end if;
    if v_entrada.canal = 'upload' and v_linha.hospital_id is distinct from (v_entrada.contexto->>'hospital_id')::uuid then
      raise exception 'linha_invalida' using errcode = '22023';
    end if;
    if v_entrada.canal = 'email' and not (v_entrada.remetente_verificado = any(v_encaminhadores))
      and not (v_entrada.remetente_verificado = any(v_emails_hospital)) then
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
