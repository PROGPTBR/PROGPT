\set ON_ERROR_STOP on
begin;
set local lock_timeout = '3s';
set local statement_timeout = '60s';
set local idle_in_transaction_session_timeout = '60s';
select pg_advisory_xact_lock(20261212, 165340);
\ir verificar-cobrancas.sql
do $$ begin
  if exists (select 1 from public.medico_automacao_config where lock_expira_em > now())
    or exists (select 1 from public.medico_outbox where status = 'processando')
    then raise exception 'Ainda há reserva de automação ou de SMTP.'; end if;
end $$;
\if :cobrancas_pendentes
  \i :cobrancas_sql
\endif
\ir verificar-cobrancas.sql
\if :cobrancas_pendentes
  do $$ begin raise exception 'Incremental de cobranças não aplicada.'; end $$;
\endif
notify pgrst, 'reload schema';
commit;
