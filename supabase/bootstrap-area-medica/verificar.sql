-- Pode ser executado separadamente em leitura depois do bootstrap.
do $$
begin
  if (select count(*) from bootstrap_area_medica.arquivos where nome ~ '^[0-9]{14}_'
      and nome not in ('20261208194303_area_medica_cnpj_alfanumerico.sql',
        '20261209120000_area_medica_timestamp_pedido.sql', '20261209183000_area_medica_evidencia_fiscal.sql',
        '20261209183001_area_medica_agenda_cirurgias.sql', '20261209235711_area_medica_pagamentos_e_revisao_agenda.sql',
        '20261210134834_area_medica_automacao_demonstrativos.sql', '20261210175903_area_medica_edicao_cirurgias.sql')) <> 91
    or (select count(*) from bootstrap_area_medica.arquivos where nome in (
      '20261207192440_area_medica_financeiro_seguro.sql',
      '20261207192903_area_medica_cadastro_hospital.sql',
      '20261207193059_area_medica_outbox.sql',
      '20261207194800_area_medica_fluxo_email.sql',
      '20261207200738_area_medica_reserva_agendador.sql',
      '20261207203656_area_medica_proteger_despacho.sql')) <> 6 then
    raise exception 'O histórico do bootstrap está incompleto.';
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
