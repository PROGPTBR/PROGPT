\set ON_ERROR_STOP on
begin;
set local lock_timeout = '3s';
set local statement_timeout = '60s';
set local idle_in_transaction_session_timeout = '60s';
select pg_advisory_xact_lock(20261209, 629618);
\ir verificar-pagamentos.sql
\if :pagamentos_pendentes
  do $$ begin
    if exists (select 1 from public.medico_automacao_config where lock_expira_em > now())
      or exists (select 1 from public.medico_outbox where status = 'processando') then
      raise exception 'Ainda há reservas de automação ou de SMTP. Confira o histórico antes de aplicar.';
    end if;
  end $$;
  \i :pagamentos_sql
\endif
\ir verificar-pagamentos.sql
\if :pagamentos_pendentes
  do $$ begin raise exception 'A incremental de pagamentos continua pendente.'; end $$;
\endif
notify pgrst, 'reload schema';
commit;
