-- Pode ser executado separadamente em leitura depois do bootstrap.
do $$
declare
  divergencia text;
begin
  if to_regclass('bootstrap_area_medica.plano') is null then
    raise notice 'Bootstrap anterior sem plano persistido. Serão verificadas as invariantes do banco.';
  else
    if not exists (select 1 from bootstrap_area_medica.plano where nome ~ '^[0-9]{14}_') then
      raise exception 'O plano de migrations do bootstrap está vazio.';
    end if;
    select coalesce(p.nome, a.nome) into divergencia
    from bootstrap_area_medica.plano p
    full join (select * from bootstrap_area_medica.arquivos where nome <> 'verificar.sql') a using (nome)
    where row(p.ordem, p.sha256_fonte, p.sha256_executado)
      is distinct from row(a.ordem, a.sha256_fonte, a.sha256_executado)
    order by coalesce(p.ordem, a.ordem)
    limit 1;
    if divergencia is not null then
      raise exception 'O histórico do bootstrap diverge do plano: %.', divergencia;
    end if;
  end if;

  if exists (
    select 1 from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p')
      and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass
        and d.objid = c.oid and d.deptype = 'e')
      and (not c.relrowsecurity or not has_table_privilege('service_role', c.oid, 'SELECT')
        or (has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE')
          and c.relname not in ('plans','product_updates')))
  ) or exists (
    select 1 from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'S'
      and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass
        and d.objid = c.oid and d.deptype = 'e')
  ) then
    raise exception 'Há tabela sem RLS ou ACL esperada, ou sequência sem política revisada.';
  end if;

  if (select count(*) from storage.buckets where not public and id in (
      'medico-backups','medico-documentos','recebimento-notas','ingest-uploads','spend-uploads','user-logos')) <> 6
    or (select count(*) from pg_extension where extname in ('pg_trgm','vector')) <> 2
    or not exists (select 1 from pg_trigger where tgrelid = 'auth.users'::regclass and tgname = 'on_auth_user_created' and tgenabled = 'O')
    or not exists (select 1 from pg_trigger where tgrelid = 'public.medico_demonstrativos'::regclass
      and tgname = 'medico_cancelar_cobranca_quitada' and tgenabled = 'O')
    or not exists (select 1 from pg_trigger where tgrelid = 'public.medico_cirurgias'::regclass
      and tgname = 'proteger_agenda_medica' and tgenabled = 'O') then
    raise exception 'Buckets privados, extensões ou triggers obrigatórios ausentes.';
  end if;

  if has_table_privilege('authenticated','public.profiles_with_email','SELECT')
    or has_table_privilege('authenticated','public.medico_banco','SELECT')
    or has_table_privilege('authenticated','public.medico_outbox','SELECT, INSERT, UPDATE, DELETE')
    or has_table_privilege('authenticated','public.medico_entradas','INSERT, UPDATE, DELETE')
    or has_table_privilege('authenticated','public.medico_cirurgias','INSERT, UPDATE, DELETE')
    or has_table_privilege('authenticated','public.medico_demonstrativos','INSERT, UPDATE, DELETE')
    or has_column_privilege('authenticated','public.profiles','super_admin','UPDATE')
    or not has_table_privilege('anon','public.product_updates','SELECT')
    or not has_table_privilege('service_role','public.profiles_with_email','SELECT')
    or has_schema_privilege('authenticated','bootstrap_area_medica','USAGE')
    or has_schema_privilege('authenticated','medico_interno','USAGE')
    or exists (
      select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef
        and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass
          and d.objid = p.oid and d.deptype = 'e')
        and (has_function_privilege('anon', p.oid, 'EXECUTE')
          or (has_function_privilege('authenticated', p.oid, 'EXECUTE')
            and p.proname not in ('is_admin','is_org_member','is_super_admin','modulos_desativados',
              'resolve_subscription_access','check_rate_limit')))
    )
    or not has_function_privilege('service_role','public.autorizar_despacho_cobranca_medica(uuid,uuid,uuid,text,bigint)','EXECUTE')
    or not has_function_privilege('service_role','public.gerenciar_agenda_medica(uuid,uuid,text,jsonb)','EXECUTE')
    or has_function_privilege('authenticated','public.gerenciar_agenda_medica(uuid,uuid,text,jsonb)','EXECUTE')
    or has_function_privilege('authenticated','public.autorizar_despacho_cobranca_medica(uuid,uuid,uuid,text,bigint)','EXECUTE') then
    raise exception 'ACL sensível da Data API divergente.';
  end if;
end;
$$;
