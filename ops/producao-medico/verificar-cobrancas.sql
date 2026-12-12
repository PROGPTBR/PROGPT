\ir verificar-contador.sql

select to_regprocedure('public.confirmar_condicao_hospitalar_medica(uuid,uuid,jsonb)') is null as cobrancas_pendentes
\gset

do $$
declare
  f oid := to_regprocedure('public.confirmar_condicao_hospitalar_medica(uuid,uuid,jsonb)');
  contexto oid := to_regprocedure('medico_interno.contexto_cobranca(public.medico_demonstrativos,public.medico_hospitais)');
  colunas integer;
begin
  select count(*) into colunas from pg_attribute
    where not attisdropped and ((attrelid='public.medico_hospitais'::regclass and attname='prazo_demonstrativo_fonte')
      or (attrelid='public.medico_demonstrativos'::regclass and attname='conferencia_hospitalar'));
  if f is null and (contexto is not null or colunas<>0) then
    raise exception 'Incremental de cobranças parcialmente aplicada.';
  end if;
  if f is not null and (contexto is null or colunas<>2 or exists(
    select 1 from pg_proc p where p.oid in (f,contexto) and (p.prosecdef
      or not has_function_privilege('service_role',p.oid,'EXECUTE')
      or has_function_privilege('anon',p.oid,'EXECUTE')
      or has_function_privilege('authenticated',p.oid,'EXECUTE'))
  ) or not exists (select 1 from pg_proc where oid='public.autorizar_despacho_cobranca_medica(uuid,uuid,uuid,text,bigint)'::regprocedure
    and position('conferencia_hospitalar' in prosrc)>0)
    or not exists (select 1 from pg_proc where oid='public.autorizar_cobranca_agenda_medica(uuid,uuid,uuid,text,uuid[])'::regprocedure
      and position('prazo_demonstrativo_fonte' in prosrc)>0))
    then raise exception 'Schema ou ACL das cobranças incompatível.'; end if;
end
$$;
