\ir verificar.sql
\if :cnpj_pendente
  do $$ begin raise exception 'A incremental de CNPJ precisa estar presente no schema da versão base.'; end $$;
\endif
\if :envio_pendente
  do $$ begin raise exception 'A incremental de horário precisa estar presente no schema da versão base.'; end $$;
\endif

select to_regclass('public.medico_nota_evidencias') is null as evidencia_pendente \gset
\if :evidencia_pendente
  do $$
  begin
    if to_regprocedure('public.vincular_evidencia_nota_medica(uuid,uuid,uuid,text,date,numeric,numeric,text,text,text,jsonb)') is not null
      or exists (select 1 from pg_attribute where attrelid = 'public.medico_hospitais'::regclass
        and attname = 'lembrete_contador_auto' and not attisdropped)
      or exists (select 1 from pg_attribute where attrelid = 'public.medico_outbox'::regclass
        and attname = 'modo_envio_nota' and not attisdropped)
    then raise exception 'Schema de evidência parcialmente aplicado.'; end if;
  end $$;
\else
  do $$
  declare
    funcao regprocedure := to_regprocedure('public.vincular_evidencia_nota_medica(uuid,uuid,uuid,text,date,numeric,numeric,text,text,text,jsonb)');
  begin
    if not exists (select 1 from pg_class where oid = 'public.medico_nota_evidencias'::regclass and relrowsecurity)
      or has_table_privilege('anon', 'public.medico_nota_evidencias', 'SELECT,INSERT,UPDATE,DELETE')
      or has_table_privilege('authenticated', 'public.medico_nota_evidencias', 'SELECT,INSERT,UPDATE,DELETE')
      or not has_table_privilege('service_role', 'public.medico_nota_evidencias', 'SELECT')
      or not has_table_privilege('service_role', 'public.medico_nota_evidencias', 'INSERT')
      or not has_table_privilege('service_role', 'public.medico_nota_evidencias', 'UPDATE')
      or not exists (select 1 from pg_attribute where attrelid = 'public.medico_hospitais'::regclass
        and attname = 'lembrete_contador_auto' and atttypid = 'boolean'::regtype and attnotnull and not attisdropped)
      or not exists (select 1 from pg_attribute where attrelid = 'public.medico_outbox'::regclass
        and attname = 'modo_envio_nota' and atttypid = 'text'::regtype and not attisdropped)
      or not exists (select 1 from pg_proc p where p.oid = funcao and not p.prosecdef
        and 'search_path=""' = any(p.proconfig)
        and has_function_privilege('service_role',p.oid,'EXECUTE')
        and not has_function_privilege('anon',p.oid,'EXECUTE')
        and not has_function_privilege('authenticated',p.oid,'EXECUTE'))
      or not exists (select 1 from pg_proc where oid = 'public.vincular_nota_fiscal_verificada(uuid,uuid,uuid,text,date,numeric,numeric,text)'::regprocedure
        and position('[0-9]{9}[0-9A-Z]{14}[0-9]{22}[0-9A-Z]{4}[0-9]' in prosrc) > 0)
    then raise exception 'Evidência, ACL, RLS ou formato de chave divergem da incremental.'; end if;
  end $$;
\endif
