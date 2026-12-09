alter table public.medico_cirurgias
  add column cancelada_em timestamptz,
  add column historico_agenda jsonb not null default '[]'::jsonb;

-- Os registros antigos marcados na Agenda já usam confirmar=true.
-- Preserva os demais históricos e os vínculos financeiros existentes.
update public.medico_cirurgias
set confirmar = true
where data > (now() at time zone 'America/Sao_Paulo')::date
  and origem = 'manual' and demonstrativo_id is null and cobrada_em is null
  and cobrancas = '[]'::jsonb and not confirmar
  and not exists (select 1 from public.medico_demonstrativos d
    where d.user_id = medico_cirurgias.user_id
      and d.itens @> jsonb_build_array(jsonb_build_object('cirurgia_id', medico_cirurgias.id)));

-- A única leitura privilegiada é verificar se o Auth já removeu a conta
-- durante cascatas. A função é privada e só é executada pelo gatilho.
create function medico_interno.proteger_agenda_medica()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_hoje date := (statement_timestamp() at time zone 'America/Sao_Paulo')::date;
  v_agenda boolean;
  v_cobranca_alterada boolean := false;
begin
  if tg_op = 'DELETE' then
    -- Mantém exclusivamente os fluxos existentes de limpeza de exemplos,
    -- exclusão da conta Auth e reinicialização após backup confirmado.
    if old.exemplo or (pg_trigger_depth() > 1 and not exists (select 1 from auth.users where id = old.user_id))
      or exists (select 1 from public.medico_reinicializacoes where user_id = old.user_id
        and status = 'limpando_arquivos') then return old; end if;
    if current_setting('medico.agenda_operacao', true) = old.id::text
      and old.confirmar and old.origem = 'manual' and old.demonstrativo_id is null
      and old.cobrada_em is null and old.cobrancas = '[]'::jsonb
      and not exists (select 1 from public.medico_demonstrativos d where d.user_id = old.user_id
        and d.itens @> jsonb_build_array(jsonb_build_object('cirurgia_id', old.id))) then return old; end if;
    raise exception 'cirurgia_exclusao_protegida' using errcode = 'P0001';
  end if;

  if new.data > v_hoje then new.confirmar := true; end if;
  if tg_op = 'UPDATE' then
    v_agenda := (to_jsonb(new) - array['demonstrativo_id', 'cobrada_em', 'cobrancas'])
      is distinct from (to_jsonb(old) - array['demonstrativo_id', 'cobrada_em', 'cobrancas']);
    v_cobranca_alterada := (new.cobrada_em, new.cobrancas) is distinct from (old.cobrada_em, old.cobrancas);
    if v_agenda and current_setting('medico.agenda_operacao', true) is distinct from old.id::text then
      raise exception 'cirurgia_alteracao_protegida' using errcode = 'P0001';
    end if;
    if old.demonstrativo_id is not null and new.demonstrativo_id is distinct from old.demonstrativo_id then
      if new.demonstrativo_id is null and pg_trigger_depth() > 1
        and (old.exemplo or not exists (select 1 from auth.users where id = old.user_id)) then return new; end if;
      raise exception 'cirurgia_com_vinculos' using errcode = 'P0001';
    end if;
    -- Um vínculo legado incompatível pode permanecer intacto ou ser regularizado
    -- pela confirmação. Nunca deixa esse estado piorar em uma escrita nova.
    if old.demonstrativo_id is not null and v_agenda
      and (new.confirmar or new.cancelada_em is not null or new.data > v_hoje) then
      raise exception 'cirurgia_com_vinculos' using errcode = 'P0001';
    end if;
    if v_cobranca_alterada then
      if new.confirmar or new.cancelada_em is not null or new.data > v_hoje or new.demonstrativo_id is not null
        or new.cobrada_em is null or new.cobrada_em > v_hoje then
        raise exception 'cirurgia_nao_realizada' using errcode = 'P0001';
      end if;
      new.cobrancas := old.cobrancas;
      if not old.cobrancas @> jsonb_build_array(new.cobrada_em) then
        new.cobrancas := old.cobrancas || jsonb_build_array(new.cobrada_em);
      end if;
      new.cobrada_em := greatest(old.cobrada_em, new.cobrada_em);
    end if;
  end if;
  if new.demonstrativo_id is not null and
    (tg_op = 'INSERT' or new.demonstrativo_id is distinct from old.demonstrativo_id) and
    (new.confirmar or new.cancelada_em is not null or new.data > v_hoje) then
    raise exception 'cirurgia_nao_realizada' using errcode = 'P0001';
  end if;
  if tg_op = 'UPDATE' and old.demonstrativo_id is null and new.demonstrativo_id is not null
    and exists (select 1 from public.medico_outbox o
      where o.user_id = old.user_id and o.hospital_id = old.hospital_id
        and o.referencia = to_char(old.data, 'YYYY-MM') and o.acao = 'cobranca_demonstrativo'
        and o.status = 'processando' and o.destinatario is not null) then
    raise exception 'cobranca_demonstrativo_em_despacho' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger proteger_agenda_medica before insert or update or delete on public.medico_cirurgias
for each row execute function medico_interno.proteger_agenda_medica();

create function medico_interno.proteger_demonstrativo_da_agenda()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.exemplo or (pg_trigger_depth() > 1 and not exists (select 1 from auth.users where id = old.user_id))
    or exists (select 1 from public.medico_reinicializacoes where user_id = old.user_id
      and status = 'limpando_arquivos') then return old; end if;
  -- Vínculos antigos também podem estar apenas no JSON, sem a FK da cirurgia.
  if exists (select 1 from public.medico_cirurgias c where c.user_id = old.user_id
    and (c.demonstrativo_id = old.id or old.itens @> jsonb_build_array(jsonb_build_object('cirurgia_id', c.id)))) then
    raise exception 'cirurgia_com_vinculos' using errcode = 'P0001';
  end if;
  return old;
end;
$$;

create trigger proteger_demonstrativo_da_agenda before delete on public.medico_demonstrativos
for each row execute function medico_interno.proteger_demonstrativo_da_agenda();

create function public.gerenciar_agenda_medica(p_user_id uuid, p_id uuid, p_acao text, p_campos jsonb)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  v_atual public.medico_cirurgias%rowtype;
  v_nova public.medico_cirurgias%rowtype;
  v_agora timestamptz := statement_timestamp();
  v_hoje date := (v_agora at time zone 'America/Sao_Paulo')::date;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 0));
  select * into v_atual from public.medico_cirurgias
    where id = p_id and user_id = p_user_id for update;
  if not found then raise exception 'cirurgia_inexistente' using errcode = 'P0001'; end if;
  if p_campos->>'revisao_agenda' is not null
    and (p_campos->>'revisao_agenda')::integer <> jsonb_array_length(v_atual.historico_agenda) then
    raise exception 'cirurgia_atualizada' using errcode = 'P0001';
  end if;
  if p_acao = 'confirmar' then
    if v_atual.cancelada_em is not null or v_atual.data > v_hoje then
      raise exception 'confirmacao_indisponivel' using errcode = 'P0001';
    end if;
    if not v_atual.confirmar then return; end if;
  elsif p_acao in ('cancelar', 'editar', 'excluir') then
    if v_atual.demonstrativo_id is not null or v_atual.cobrada_em is not null
      or jsonb_array_length(v_atual.cobrancas) > 0 or v_atual.origem <> 'manual'
      or exists (
        select 1 from public.medico_demonstrativos d
        where d.user_id = p_user_id and d.itens @> jsonb_build_array(jsonb_build_object('cirurgia_id', p_id))
      ) then
      raise exception 'cirurgia_com_vinculos' using errcode = 'P0001';
    end if;
    if not v_atual.confirmar then
      raise exception 'cirurgia_ja_realizada' using errcode = 'P0001';
    end if;
    if p_acao = 'excluir' then
      perform set_config('medico.agenda_operacao', p_id::text, true);
      delete from public.medico_cirurgias where id = p_id and user_id = p_user_id;
      perform set_config('medico.agenda_operacao', '', true);
      return;
    end if;
    if p_acao = 'cancelar' and v_atual.cancelada_em is not null then return; end if;
  else
    raise exception 'acao_invalida' using errcode = '22023';
  end if;

  v_nova := v_atual;
  if p_acao = 'editar' then
    v_nova := jsonb_populate_record(v_atual, p_campos);
    if (v_atual.cancelada_em is not null or v_nova.data is distinct from v_atual.data)
      and v_nova.data < v_hoje then
      raise exception 'remarcacao_no_passado' using errcode = 'P0001';
    end if;
    if not exists (select 1 from public.medico_hospitais
      where id = v_nova.hospital_id and user_id = p_user_id) then
      raise exception 'hospital_invalido' using errcode = 'P0001';
    end if;
    if exists (select 1 from public.candidatas_cirurgia_medica(
      p_user_id, v_nova.hospital_id, to_jsonb(v_nova)) c where c.id <> p_id) then
      raise exception 'cirurgia_duplicada' using errcode = 'P0001';
    end if;
  end if;

  perform set_config('medico.agenda_operacao', p_id::text, true);
  update public.medico_cirurgias set
    data = v_nova.data, hora = v_nova.hora, hospital_id = v_nova.hospital_id,
    paciente = v_nova.paciente, procedimento = v_nova.procedimento,
    convenio = v_nova.convenio, funcao = v_nova.funcao, valor = v_nova.valor,
    registro = v_nova.registro, atendimento = v_nova.atendimento, carteirinha = v_nova.carteirinha,
    senha = v_nova.senha, tuss = v_nova.tuss, observacao = v_nova.observacao,
    confirmar = p_acao <> 'confirmar',
    cancelada_em = case when p_acao = 'cancelar' then v_agora end,
    historico_agenda = historico_agenda || jsonb_build_array(jsonb_build_object(
      'acao', p_acao, 'em', v_agora, 'data_anterior', v_atual.data, 'hora_anterior', v_atual.hora,
      'hospital_anterior', v_atual.hospital_id, 'cancelada_em_anterior', v_atual.cancelada_em,
      'data', v_nova.data, 'hora', v_nova.hora, 'hospital_id', v_nova.hospital_id))
  where id = p_id and user_id = p_user_id;
  perform set_config('medico.agenda_operacao', '', true);
end;
$$;

-- Fecha a seleção de procedimentos junto à fila antes de entregar ao SMTP.
-- Os mesmos locks são usados pelas RPCs de Agenda e de importação.
create function public.autorizar_cobranca_agenda_medica(
  p_user_id uuid, p_id uuid, p_reserva uuid, p_destinatario text, p_cirurgias uuid[]
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  v_outbox public.medico_outbox%rowtype;
  v_total integer;
begin
  if coalesce(cardinality(p_cirurgias), 0) = 0 then return false; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 0));
  select * into v_outbox from public.medico_outbox
    where id = p_id and user_id = p_user_id and reserva_token = p_reserva
      and acao = 'cobranca_demonstrativo' and status = 'processando'
      and destinatario is null for update;
  if not found then return false; end if;
  select count(*) into v_total from (
    select c.id from public.medico_cirurgias c
    where c.id = any(p_cirurgias) and c.user_id = p_user_id and c.hospital_id = v_outbox.hospital_id
      and to_char(c.data, 'YYYY-MM') = v_outbox.referencia and not c.exemplo
      and c.data <= (statement_timestamp() at time zone 'America/Sao_Paulo')::date
      and not c.confirmar and c.cancelada_em is null and c.demonstrativo_id is null
    order by c.id for update
  ) elegiveis;
  if v_total <> cardinality(p_cirurgias) then return false; end if;
  update public.medico_outbox set destinatario = p_destinatario where id = p_id;
  return true;
end;
$$;

revoke execute on function medico_interno.proteger_agenda_medica() from public, anon, authenticated, service_role;
revoke execute on function medico_interno.proteger_demonstrativo_da_agenda() from public, anon, authenticated, service_role;
revoke execute on function public.gerenciar_agenda_medica(uuid, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.gerenciar_agenda_medica(uuid, uuid, text, jsonb) to service_role;
revoke execute on function public.autorizar_cobranca_agenda_medica(uuid, uuid, uuid, text, uuid[]) from public, anon, authenticated;
grant execute on function public.autorizar_cobranca_agenda_medica(uuid, uuid, uuid, text, uuid[]) to service_role;
