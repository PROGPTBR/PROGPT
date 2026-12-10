\ir verificar-agenda.sql
\if :agenda_pendente
  do $$ begin raise exception 'A migration histórica da Agenda é pré-requisito da versão d4717b42.'; end $$;
\endif

select to_regprocedure('public.confirmar_cobertura_bancaria_medica(uuid,uuid,date,date,boolean)') is null as pagamentos_pendentes \gset
\if :pagamentos_pendentes
  do $$ begin
    if exists (select 1 from pg_attribute where not attisdropped and
      ((attrelid = 'public.medico_extratos_importados'::regclass and attname in ('versao','versao_cobertura'))
       or (attrelid = 'public.medico_movimentos'::regclass and attname like 'manual\_%' escape '\')))
       or to_regprocedure('public.registrar_pagamento_manual_medico(uuid,uuid,uuid,uuid,date,numeric,text,uuid,text,boolean)') is not null
    then raise exception 'A nova migration está parcialmente aplicada.'; end if;
  end $$;
\else
  do $$ begin
    if (select count(*) from pg_proc where oid in (
      to_regprocedure('public.confirmar_cobertura_bancaria_medica(uuid,uuid,date,date,boolean)'),
      to_regprocedure('public.registrar_pagamento_manual_medico(uuid,uuid,uuid,uuid,date,numeric,text,uuid,text,boolean)'),
      to_regprocedure('public.importar_extrato_medico(uuid,text,text,jsonb,jsonb)'),
      to_regprocedure('public.relogio_financeiro_medico()'))
      and not prosecdef and has_function_privilege('service_role',oid,'EXECUTE')
      and not has_function_privilege('anon',oid,'EXECUTE') and not has_function_privilege('authenticated',oid,'EXECUTE')) <> 4
      or not exists (select 1 from pg_trigger where tgrelid='public.medico_extratos_importados'::regclass
        and tgname='medico_versionar_extrato' and tgenabled='O')
      or not exists (select 1 from pg_index where indexrelid=to_regclass('public.medico_extratos_user_versao_idx') and indisunique and indisvalid)
      or exists (select 1 from unnest(array['anon','authenticated','service_role']) as r(papel)
        cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','TRIGGER','REFERENCES','MAINTAIN']) as p(privilegio)
        where has_table_privilege(papel,'public.medico_cirurgias',privilegio) <>
          (case papel when 'authenticated' then privilegio='SELECT'
            when 'service_role' then privilegio in ('SELECT','INSERT','UPDATE','DELETE') else false end))
      or exists (select 1 from unnest(array['anon','authenticated','service_role']) as r(papel)
        cross join unnest(array['SELECT','INSERT','UPDATE','REFERENCES']) as p(privilegio)
        where has_any_column_privilege(papel,'public.medico_cirurgias',privilegio) <>
          (case papel when 'authenticated' then privilegio='SELECT'
            when 'service_role' then privilegio in ('SELECT','INSERT','UPDATE') else false end))
    then raise exception 'RPC, ACL ou versionamento dos extratos divergente.'; end if;
  end $$;
\endif
