\set ON_ERROR_STOP on
begin;
set local lock_timeout = '3s';
set local statement_timeout = '60s';
set local idle_in_transaction_session_timeout = '60s';
select pg_advisory_xact_lock(20261209, 629618);
\ir verificar-fiscal.sql
\if :evidencia_pendente
  \i :evidencia_sql
\endif
\ir verificar-fiscal.sql
\if :evidencia_pendente
  do $$ begin raise exception 'A incremental fiscal continua pendente.'; end $$;
\endif
notify pgrst, 'reload schema';
commit;
