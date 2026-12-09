\set ON_ERROR_STOP on
begin;
set local lock_timeout = '3s';
set local statement_timeout = '60s';
set local idle_in_transaction_session_timeout = '60s';
select pg_advisory_xact_lock(20261209, 629618);
-- Impede escrita concorrente nas duas tabelas medidas sem bloquear o inbound.
lock table public.medico_hospitais, public.medico_outbox in share mode;
\ir verificar.sql

create temp view integridade_medica as
select 'hospitais' as objeto, count(*) as linhas, bit_xor(hashtextextended(to_jsonb(h)::text, 0)) as resumo
  from public.medico_hospitais h
union all
select 'outbox', count(*), bit_xor(hashtextextended(to_jsonb(f)::text, 0)) from public.medico_outbox f
union all
select 'acl_confirmacao', p.proowner::bigint, hashtextextended(coalesce(p.proacl::text, ''), 0)
  from pg_proc p where p.oid = 'public.confirmar_pedido_nota_medico(uuid,uuid,text)'::regprocedure;
create temp table integridade_antes on commit drop as select * from integridade_medica;

\if :cnpj_pendente
  \i :cnpj_sql
\endif
\if :envio_pendente
  \i :envio_sql
\endif
\ir verificar.sql
\if :cnpj_pendente
  do $$ begin raise exception 'Migração de CNPJ ainda pendente após execução.'; end $$;
\endif
\if :envio_pendente
  do $$ begin raise exception 'Migração do horário ainda pendente após execução.'; end $$;
\endif

do $$
begin
  if exists (select * from integridade_medica except select * from integridade_antes)
    or exists (select * from integridade_antes except select * from integridade_medica) then
    raise exception 'Dados ou privilégios divergiram. A transação foi abortada.';
  end if;
end $$;
commit;
