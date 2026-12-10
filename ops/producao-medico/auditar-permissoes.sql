-- Inventário somente leitura. Mostra ACL efetiva, inclusive PUBLIC e herança.
with tabelas as (
  select c.oid, c.relname, c.relrowsecurity, c.relforcerowsecurity
  from pg_class c join pg_namespace n on n.oid=c.relnamespace
  where n.nspname='public' and c.relkind in ('r','p') and c.relname like 'medico\_%' escape '\'
)
select t.relname as tabela, t.relrowsecurity as rls, t.relforcerowsecurity as force_rls, r.papel,
  array(select p from unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','TRIGGER','REFERENCES','MAINTAIN']) p
    where has_table_privilege(r.papel,t.oid,p)) as privilegios_efetivos,
  array(select p from unnest(array['SELECT','INSERT','UPDATE','REFERENCES']) p
    where not has_table_privilege(r.papel,t.oid,p) and has_any_column_privilege(r.papel,t.oid,p)) as grants_por_coluna,
  array(select policyname || ':' || cmd || ':' || roles::text from pg_policies
    where schemaname='public' and tablename=t.relname order by policyname) as politicas
from tabelas t cross join unnest(array['anon','authenticated','service_role']) as r(papel)
order by t.relname, r.papel;
