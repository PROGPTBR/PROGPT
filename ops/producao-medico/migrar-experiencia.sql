\set ON_ERROR_STOP on
begin;
set local lock_timeout = '3s';
set local statement_timeout = '60s';
set local idle_in_transaction_session_timeout = '60s';
select pg_advisory_xact_lock(20261209, 629618);
\ir verificar-experiencia.sql

do $$ begin
  if exists (select 1 from public.medico_automacao_config where lock_expira_em > now())
    or exists (select 1 from public.medico_outbox where status = 'processando') then
    raise exception 'Ainda há reservas de automação ou de SMTP.';
  end if;
end $$;

\if :pagamentos_pendentes
  \i :pagamentos_sql
\endif
\if :demonstrativos_pendentes
  \i :demonstrativos_sql
\endif
\if :edicao_pendente
  \i :edicao_sql
\endif
\ir verificar-experiencia.sql
\if :pagamentos_pendentes
  do $$ begin raise exception 'Incremental de pagamentos pendente.'; end $$;
\endif
\if :demonstrativos_pendentes
  do $$ begin raise exception 'Incremental de demonstrativos pendente.'; end $$;
\endif
\if :edicao_pendente
  do $$ begin raise exception 'Incremental de edição pendente.'; end $$;
\endif
notify pgrst, 'reload schema';
commit;
