\set ON_ERROR_STOP on
\if :{?confirmar_bootstrap_hml}
\else
\set confirmar_bootstrap_hml false
\endif
\if :confirmar_bootstrap_hml
\else
do $$ begin raise exception 'Bootstrap reservado ao Supabase vazio de homologação. Confirme o destino antes de executar.'; end $$;
\endif

begin;
set local lock_timeout = '10s';
set local search_path = public, extensions;

do $$
begin
  if current_user <> 'postgres' or current_database() <> 'postgres' then
    raise exception 'Conecte ao banco postgres como o administrador do projeto de homologação.';
  end if;
  if not pg_try_advisory_xact_lock(hashtext('2bsupply:bootstrap-area-medica'), 0) then
    raise exception 'Outro bootstrap está em execução no banco.';
  end if;
  if to_regclass('auth.users') is null or to_regclass('storage.buckets') is null
    or to_regclass('storage.objects') is null or to_regnamespace('extensions') is null
    or to_regrole('anon') is null or to_regrole('authenticated') is null or to_regrole('service_role') is null then
    raise exception 'Auth, Storage, extensions e os papéis nativos do Supabase precisam estar instalados.';
  end if;
  if to_regnamespace('bootstrap_area_medica') is not null or to_regnamespace('medico_interno') is not null
    or exists (select 1 from auth.users)
    or exists (select 1 from storage.buckets where id in (
      'ingest-uploads','spend-uploads','user-logos','recebimento-notas','medico-documentos','medico-backups'))
    or exists (
      select 1 from pg_class c
      where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m','f','S')
        and not exists (select 1 from pg_depend d
          where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
    )
    or exists (
      select 1 from pg_proc p
      where p.pronamespace = 'public'::regnamespace
        and not exists (select 1 from pg_depend d
          where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
    ) then
    raise exception 'Banco não vazio ou bootstrap já realizado. Nenhuma migration será reaplicada.';
  end if;
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    if exists (select 1 from supabase_migrations.schema_migrations) then
      raise exception 'O banco já tem histórico gerenciado pela CLI. O bootstrap exige um projeto vazio.';
    end if;
  end if;
end;
$$;

create extension if not exists vector with schema extensions;
create extension if not exists pg_trgm with schema extensions;

create schema bootstrap_area_medica;
revoke all on schema bootstrap_area_medica from public, anon, authenticated, service_role;
create table bootstrap_area_medica.arquivos (
  ordem integer primary key,
  nome text not null unique,
  sha256_fonte text not null check (length(sha256_fonte) = 64),
  sha256_executado text not null check (length(sha256_executado) = 64),
  aplicado_em timestamptz not null default now()
);
revoke all on bootstrap_area_medica.arquivos from public, anon, authenticated, service_role;
