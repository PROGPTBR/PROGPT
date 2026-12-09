\ir verificar-fiscal.sql
\if :evidencia_pendente
  do $$ begin raise exception 'A migration de evidência fiscal deve estar instalada na base 18cdc2b.'; end $$;
\endif

select not exists (
  select from pg_attribute where attrelid = 'public.medico_cirurgias'::regclass
    and attname = 'historico_agenda' and not attisdropped
) as agenda_pendente \gset

do $$
declare
  v_tabela regclass := 'public.medico_cirurgias'::regclass;
  v_agenda regprocedure := to_regprocedure('public.gerenciar_agenda_medica(uuid,uuid,text,jsonb)');
  v_cobranca regprocedure := to_regprocedure('public.autorizar_cobranca_agenda_medica(uuid,uuid,uuid,text,uuid[])');
  v_protecao regprocedure := to_regprocedure('medico_interno.proteger_agenda_medica()');
  v_protecao_demo regprocedure := to_regprocedure('medico_interno.proteger_demonstrativo_da_agenda()');
  v_colunas integer;
begin
  select count(*) into v_colunas from pg_attribute where attrelid = v_tabela and not attisdropped
    and ((attname = 'historico_agenda' and atttypid = 'jsonb'::regtype and attnotnull)
      or (attname = 'cancelada_em' and atttypid = 'timestamptz'::regtype));
  if exists (select 1 from pg_class where oid = v_tabela and not relrowsecurity)
    or has_table_privilege('authenticated', v_tabela, 'INSERT,UPDATE,DELETE')
    or has_table_privilege('anon', v_tabela, 'SELECT,INSERT,UPDATE,DELETE')
    or exists (select 1 from unnest(array['SELECT','INSERT','UPDATE','DELETE']) p
      where not has_table_privilege('service_role', v_tabela, p))
    then raise exception 'RLS ou ACL da tabela de cirurgias divergente.'; end if;
  if v_colunas = 0 and v_agenda is null and v_cobranca is null and v_protecao is null and v_protecao_demo is null
    and not exists (select 1 from pg_attribute where attrelid = v_tabela and not attisdropped
      and attname in ('historico_agenda','cancelada_em')) then return; end if;
  if v_colunas <> 2 or v_agenda is null or v_cobranca is null or v_protecao is null or v_protecao_demo is null
    or exists (select 1 from pg_proc where oid in (v_agenda, v_cobranca)
      and (prosecdef or not has_function_privilege('service_role', oid, 'EXECUTE')
        or has_function_privilege('authenticated', oid, 'EXECUTE') or has_function_privilege('anon', oid, 'EXECUTE')))
    or exists (select 1 from pg_proc where oid in (v_protecao, v_protecao_demo) and (not prosecdef
      or has_function_privilege('service_role', oid, 'EXECUTE')
      or has_function_privilege('authenticated', oid, 'EXECUTE') or has_function_privilege('anon', oid, 'EXECUTE')))
    or not exists (select 1 from pg_trigger where tgrelid = v_tabela and tgfoid = v_protecao
      and tgname = 'proteger_agenda_medica' and tgenabled = 'O' and tgtype = 31)
    or not exists (select 1 from pg_trigger where tgrelid = 'public.medico_demonstrativos'::regclass and tgfoid = v_protecao_demo
      and tgname = 'proteger_demonstrativo_da_agenda' and tgenabled = 'O' and tgtype = 11)
    then raise exception 'Schema de Agenda parcialmente aplicado ou proteção divergente.'; end if;
end $$;

select count(*) as cirurgias, count(*) filter (where origem = 'upload') as importadas,
  count(*) filter (where demonstrativo_id is not null) as com_demonstrativo,
  count(*) filter (where demonstrativo_id is not null and
    (confirmar or data > (statement_timestamp() at time zone 'America/Sao_Paulo')::date)) as vinculos_legados_a_revisar
from public.medico_cirurgias;
