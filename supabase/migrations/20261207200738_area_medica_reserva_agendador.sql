-- Faz a reserva e o filtro no próprio Postgres, inclusive com PostgREST 12.
create function public.reservar_automacao_medica(p_user_id uuid, p_token uuid, p_agendada boolean)
returns integer language sql security invoker set search_path = '' as $$
  update public.medico_automacao_config
    set lock_token = p_token, lock_expira_em = now() + interval '10 minutes', updated_at = now()
    where user_id = p_user_id and estado = 'ativa'
      and (not p_agendada or proxima_execucao_em <= now())
      and (lock_expira_em is null or lock_expira_em <= now())
    returning geracao;
$$;
revoke execute on function public.reservar_automacao_medica(uuid,uuid,boolean) from public, anon, authenticated;
grant execute on function public.reservar_automacao_medica(uuid,uuid,boolean) to service_role;

-- A proveniência de mensagens e anexos só é gravada pelas rotas autenticadas
-- da aplicação e pelo inbound verificado. Leituras continuam sujeitas à RLS.
revoke insert, update, delete on public.medico_entradas from public, anon, authenticated;
grant select, insert, update, delete on public.medico_entradas to service_role;

-- A exclusão de conta pelo Auth também remove documentos por cascata. O
-- gatilho marca o objeto privado para limpeza sem dar ao Auth acesso à tabela.
create schema if not exists medico_interno;
revoke all on schema medico_interno from public, anon, authenticated;
create function medico_interno.cancelar_upload_original_excluido()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if pg_catalog.starts_with(old.caminho, old.user_id::text || '/') then
    update public.medico_originais_upload set estado = 'cancelado', limpar_em = clock_timestamp() + interval '1 hour'
      where user_id = old.user_id and caminho = old.caminho;
  end if;
  return old;
end;
$$;
revoke execute on function medico_interno.cancelar_upload_original_excluido() from public, anon, authenticated;
drop trigger medico_cancelar_upload_original_excluido on public.medico_documentos;
create trigger medico_cancelar_upload_original_excluido after delete on public.medico_documentos
  for each row execute function medico_interno.cancelar_upload_original_excluido();

create index medico_entradas_message_id_idx on public.medico_entradas
  (user_id, remetente_verificado, (lower(trim(cabecalhos_medicos->>'message-id'))))
  where canal = 'email' and autenticacao_consultada and remetente_verificado is not null;

create function medico_interno.descartar_email_medico_repetido() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  mensagem text := lower(trim(new.cabecalhos_medicos->>'message-id'));
begin
  if not new.autenticacao_consultada or new.remetente_verificado is null or coalesce(mensagem,'') = '' then return new; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(new.user_id::text || ':email:' || mensagem,0));
  if exists (
    select 1 from public.medico_entradas e
    where e.user_id = new.user_id and e.canal = 'email' and e.autenticacao_consultada
      and e.remetente_verificado = new.remetente_verificado and lower(trim(e.cabecalhos_medicos->>'message-id')) = mensagem
  ) then return null; end if;
  return new;
end;
$$;
create trigger medico_descartar_email_repetido before insert on public.medico_entradas for each row
  when (new.canal = 'email') execute function medico_interno.descartar_email_medico_repetido();
