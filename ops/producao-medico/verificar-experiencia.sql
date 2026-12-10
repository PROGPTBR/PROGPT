\ir verificar-pagamentos.sql

select to_regprocedure('public.conciliar_autorizacao_recebida(uuid,uuid,timestamptz,jsonb,jsonb)') is null as demonstrativos_pendentes,
       to_regprocedure('public.editar_cadastro_cirurgia_medica(uuid,uuid,integer,jsonb)') is null as edicao_pendente
  \gset

do $$
declare
  autorizado oid := to_regprocedure('public.conciliar_autorizacao_recebida(uuid,uuid,timestamptz,jsonb,jsonb)');
  edicao oid := to_regprocedure('public.editar_cadastro_cirurgia_medica(uuid,uuid,integer,jsonb)');
  colunas integer;
  f oid;
begin
  select count(*) into colunas from pg_attribute
    where not attisdropped and (
      (attrelid = 'public.medico_cirurgias'::regclass and attname in ('revisao_cadastro','historico_cadastro','previsto_revisado','previsto_base_divergencia'))
      or (attrelid = 'public.medico_demonstrativos'::regclass and attname = 'cobertura_integral'));
  if (edicao is null and colunas <> 0) or (edicao is not null and (colunas <> 5 or autorizado is null)) then
    raise exception 'Schema de edição parcialmente aplicado.';
  end if;
  if (autorizado is null) <> (not exists (
    select 1 from pg_attribute where not attisdropped and attrelid = 'public.medico_demonstrativos'::regclass
      and attname = 'entrada_origem_id'
  )) then raise exception 'Schema de demonstrativos parcialmente aplicado.'; end if;
  for f in select unnest(array[autorizado,edicao]) loop
    if f is null then continue; end if;
    if not has_function_privilege('service_role',f,'EXECUTE') or has_function_privilege('anon',f,'EXECUTE')
      or has_function_privilege('authenticated',f,'EXECUTE') or exists (select 1 from pg_proc where oid=f and prosecdef)
      then raise exception 'Privilégios inesperados nas RPCs da experiência.'; end if;
  end loop;
  if edicao is not null and (select count(*) from pg_trigger where tgrelid='public.medico_cirurgias'::regclass and tgenabled='O'
    and tgname in ('aa_medico_normalizar_competencia','zz_medico_versionar_cadastro')) <> 2
    then raise exception 'Gatilhos da edição ausentes.'; end if;
end
$$;
