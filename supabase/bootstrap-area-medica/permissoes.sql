-- Política explícita do projeto novo. Normaliza ACLs herdadas do Supabase
-- antigo somente nos objetos da aplicação criados pela cadeia acima.
do $$
declare
  objeto record;
begin
  for objeto in select c.relname, c.relkind from pg_class c
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m','S')
      and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass
        and d.objid = c.oid and d.deptype = 'e')
  loop
    if objeto.relkind = 'S' then
      execute format('revoke all on sequence public.%I from public, anon, authenticated, service_role', objeto.relname);
    else
      execute format('revoke all on table public.%I from public, anon, authenticated, service_role', objeto.relname);
    end if;
  end loop;
  for objeto in select p.oid::regprocedure as assinatura from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'
      and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass
        and d.objid = p.oid and d.deptype = 'e')
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', objeto.assinatura);
  end loop;
end;
$$;

grant usage on schema public to anon, authenticated, service_role;
grant usage on schema extensions to authenticated, service_role;

grant select, insert, update, delete on table
  public.api_usage_events, public.articles, public.assistant_runs, public.audit_log,
  public.billing_settings, public.billing_webhook_events, public.chunks,
  public.comprador_quotes, public.comprador_replies, public.comprador_settings,
  public.dashboards, public.fluxo_aprovacoes, public.fluxo_etapas, public.fluxo_processos,
  public.fluxo_slas, public.ingestion_jobs, public.materials,
  public.medico_alocacoes, public.medico_automacao_atividades, public.medico_automacao_config,
  public.medico_automacao_execucoes, public.medico_banco, public.medico_cirurgias, public.medico_config,
  public.medico_demonstrativos, public.medico_documentos, public.medico_entradas,
  public.medico_extratos_importados, public.medico_hospitais, public.medico_indicacoes,
  public.medico_movimentos, public.medico_nota_evidencias, public.medico_outbox, public.message_feedback, public.orgs,
  public.pending_signups, public.plans, public.plataforma_templates, public.proc2pay_approvals,
  public.proc2pay_processes, public.proc2pay_stage_runs, public.product_updates, public.profiles,
  public.prompt_favorites, public.prompts, public.rate_limit_events, public.rate_limit_events_anon,
  public.recebimento_entradas, public.recebimento_notas, public.recebimento_pedidos, public.sessions,
  public.simulador_simulacoes, public.spend_invoices, public.subscription_seats, public.subscriptions,
  public.supplier_searches, public.suppliers, public.templates
to service_role;
grant select, insert on public.medico_entrada_descartes, public.medico_movimento_descartes to service_role;
grant select, insert, update on public.medico_originais_upload, public.medico_reinicializacoes to service_role;
grant select, insert, delete on public.medico_reinicializacao_arquivos to service_role;
grant select on public.profiles_with_email to service_role;

grant select on public.plans, public.product_updates to anon;
grant select on public.chunks, public.medico_automacao_atividades, public.medico_automacao_config,
  public.medico_automacao_execucoes, public.medico_cirurgias, public.medico_demonstrativos,
  public.medico_documentos, public.medico_entradas, public.medico_indicacoes, public.medico_movimentos,
  public.orgs, public.plans, public.plataforma_templates, public.profiles, public.prompts,
  public.subscription_seats, public.subscriptions, public.templates to authenticated;
grant select, delete on public.articles to authenticated;
grant select, insert on public.assistant_runs to authenticated;
grant select, insert, delete on public.prompt_favorites, public.supplier_searches to authenticated;
grant select, insert, update, delete on
  public.comprador_quotes, public.comprador_replies, public.comprador_settings, public.dashboards,
  public.fluxo_aprovacoes, public.fluxo_etapas, public.fluxo_processos, public.fluxo_slas,
  public.ingestion_jobs, public.materials, public.medico_config, public.medico_hospitais,
  public.message_feedback, public.proc2pay_approvals, public.proc2pay_processes, public.proc2pay_stage_runs,
  public.product_updates, public.recebimento_entradas, public.recebimento_notas, public.recebimento_pedidos,
  public.sessions, public.simulador_simulacoes, public.spend_invoices, public.suppliers to authenticated;

-- A política legada de atualização do próprio perfil não distingue colunas.
-- O cadastro edita apenas dados de perfil. A rota de administração também
-- edita role com sessão de admin, e o gatilho abaixo conserva essa condição.
grant update (display_name, full_name, cpf_cnpj, phone, professional_requirement, role)
  on public.profiles to authenticated;
create function bootstrap_area_medica.proteger_papel_perfil() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if current_user = 'authenticated' and new.role is distinct from old.role and not public.is_admin() then
    raise insufficient_privilege using message = 'Somente administradores podem alterar o papel do perfil.';
  end if;
  return new;
end;
$$;
revoke execute on function bootstrap_area_medica.proteger_papel_perfil() from public, anon, authenticated, service_role;
create trigger hml_proteger_papel_perfil before update of role on public.profiles
for each row execute function bootstrap_area_medica.proteger_papel_perfil();

grant execute on function public.is_admin(), public.is_org_member(uuid), public.is_super_admin(),
  public.modulos_desativados(), public.resolve_subscription_access(),
  public.check_rate_limit(text, integer, integer), public.normalizar_nome_hospital(text)
to authenticated, service_role;
grant execute on function public.user_id_by_email(text), public.admin_top_queries(integer, integer),
  public.admin_api_usage_daily(integer), public.admin_api_usage_by_user(integer),
  public.match_chunks(vector, integer), public.search_chunks_fts(text, integer)
to service_role;

-- O restante dos buckets é definido em 0063, 0071 e 20261203202758.
-- Os três abaixo eram instalados por scripts separados. O limite do primeiro
-- respeita o teto de 50 MB do plano Free.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('ingest-uploads', 'ingest-uploads', false, 50000000, null),
  ('spend-uploads', 'spend-uploads', false, 15728640, null),
  ('user-logos', 'user-logos', false, 2097152, array['image/png','image/jpeg']);

create policy hml_upload_admin_proprio on storage.objects
for all to authenticated
using (bucket_id = 'ingest-uploads' and public.is_admin() and (storage.foldername(name))[1] = auth.uid()::text)
with check (bucket_id = 'ingest-uploads' and public.is_admin() and (storage.foldername(name))[1] = auth.uid()::text);

create policy hml_upload_proprietario on storage.objects
for all to authenticated
using (bucket_id in ('spend-uploads','user-logos') and (storage.foldername(name))[1] = auth.uid()::text)
with check (bucket_id in ('spend-uploads','user-logos') and (storage.foldername(name))[1] = auth.uid()::text);
