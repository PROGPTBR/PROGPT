-- Gerenciamento seguro dos dados operacionais da Área Médica.
-- A migration é autocontida porque ainda não foi aplicada em produção.

create table if not exists public.medico_reinicializacoes (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'preparando'
    check (status in ('preparando', 'backup_concluido', 'limpando_arquivos', 'concluida', 'falhou')),
  automacao_estado_anterior text not null default 'inativa'
    check (automacao_estado_anterior in ('inativa', 'ativa', 'pausada')),
  automacao_proxima_execucao_anterior timestamptz,
  automacao_geracao bigint not null default 0,
  backup_caminho text,
  backup_sha256 text check (backup_sha256 ~ '^[a-f0-9]{64}$'),
  backup_verificado_em timestamptz,
  backup_expira_em timestamptz,
  lease_token uuid,
  lease_expira_em timestamptz,
  contagens jsonb not null default '{}'::jsonb,
  erro_codigo text not null default '',
  iniciada_em timestamptz not null default now(),
  concluida_em timestamptz,
  updated_at timestamptz not null default now()
);

create unique index if not exists medico_reinicializacoes_ativa_idx
  on public.medico_reinicializacoes(user_id)
  where status in ('preparando', 'backup_concluido', 'limpando_arquivos');
create index if not exists medico_reinicializacoes_user_idx
  on public.medico_reinicializacoes(user_id, iniciada_em desc);
create index if not exists medico_reinicializacoes_backup_expira_idx
  on public.medico_reinicializacoes(backup_expira_em)
  where backup_expira_em is not null;

alter table public.medico_reinicializacoes enable row level security;
revoke all on public.medico_reinicializacoes from public, anon, authenticated;
grant select, insert, update on public.medico_reinicializacoes to service_role;

create table public.medico_reinicializacao_arquivos (
  operacao_id uuid not null references public.medico_reinicializacoes(id) on delete cascade,
  caminho text not null,
  primary key (operacao_id, caminho)
);
alter table public.medico_reinicializacao_arquivos enable row level security;
revoke all on public.medico_reinicializacao_arquivos from public, anon, authenticated;
grant select, insert, delete on public.medico_reinicializacao_arquivos to service_role;
create index if not exists medico_documentos_caminho_idx on public.medico_documentos(caminho);

alter table public.medico_entradas
  add column if not exists reinicializacao_id uuid
    references public.medico_reinicializacoes(id) on delete set null;

alter table public.medico_automacao_config
  add column if not exists geracao bigint not null default 0;
alter table public.medico_automacao_execucoes
  add column if not exists geracao bigint not null default 0;
alter table public.medico_automacao_atividades
  add column if not exists geracao bigint not null default 0;

-- Tombstones internos impedem que retries de webhooks antigos ressuscitem
-- eventos apagados. Eles não contêm conteúdo clínico ou financeiro.
create table if not exists public.medico_entrada_descartes (
  user_id uuid not null references auth.users(id) on delete cascade,
  canal text not null,
  origem_id text not null,
  descartada_em timestamptz not null default now(),
  primary key (user_id, canal, origem_id)
);
create table if not exists public.medico_movimento_descartes (
  user_id uuid not null references auth.users(id) on delete cascade,
  origem text not null,
  transacao_id text not null,
  sentido text not null,
  descartado_em timestamptz not null default now(),
  primary key (user_id, origem, transacao_id, sentido)
);
alter table public.medico_entrada_descartes enable row level security;
alter table public.medico_movimento_descartes enable row level security;
-- Sem policies: metadados de deduplicação são exclusivamente internos.
revoke all on public.medico_entrada_descartes, public.medico_movimento_descartes from public, anon, authenticated;
grant select, insert on public.medico_entrada_descartes, public.medico_movimento_descartes to service_role;

-- O trigger precisa enxergar a operação mesmo quando a escrita é feita por
-- authenticated, cuja RLS não pode ler medico_reinicializacoes. SECURITY
-- DEFINER é limitado a uma consulta booleana, não recebe id arbitrário do
-- cliente, não retorna dados e não pode ser invocado por roles da API.
create or replace function public.bloquear_escrita_durante_reinicializacao()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_user_id uuid;
begin
  v_user_id := case when tg_op = 'DELETE' then old.user_id else new.user_id end;
  if exists (
    select 1 from public.medico_reinicializacoes
     where user_id = v_user_id
       and (
         status in ('preparando', 'backup_concluido')
         or (status = 'limpando_arquivos' and tg_op <> 'DELETE')
       )
  ) then
    raise exception 'reinicializacao_em_andamento' using errcode = '55000';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

-- Classifica entradas novas dentro da mesma instrução que as insere. Isso
-- elimina a corrida entre consultar a operação e persistir o webhook.
create or replace function public.classificar_entrada_durante_reinicializacao()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (
    select 1 from public.medico_entrada_descartes
     where user_id = new.user_id and canal = new.canal and origem_id = new.origem_id
  ) then return null; end if;
  select id into new.reinicializacao_id
    from public.medico_reinicializacoes
   where user_id = new.user_id
     and status in ('preparando', 'backup_concluido', 'limpando_arquivos')
   limit 1;
  return new;
end;
$$;

create or replace function public.descartar_retry_movimento_antigo()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (
    select 1 from public.medico_movimento_descartes
     where user_id = new.user_id and origem = new.origem
       and transacao_id = new.transacao_id and sentido = new.sentido
  ) then return null; end if;
  return new;
end;
$$;

-- Um lease antigo carrega a geração que adquiriu. Depois do reset a geração
-- aumenta e suas gravações permanecem inválidas, inclusive após a conclusão.
create or replace function public.bloquear_automacao_obsoleta()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if not exists (
    select 1 from public.medico_automacao_config
     where user_id = new.user_id and geracao = new.geracao
  ) then raise exception 'automacao_obsoleta' using errcode = '55000'; end if;
  return new;
end;
$$;

create or replace function public.bloquear_config_automacao_durante_reinicializacao()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (
    select 1 from public.medico_reinicializacoes
     where user_id = new.user_id
       and status in ('preparando', 'backup_concluido', 'limpando_arquivos')
  ) then raise exception 'reinicializacao_em_andamento' using errcode = '55000'; end if;
  return new;
end;
$$;

do $$
declare t text;
begin
  foreach t in array array[
    'medico_cirurgias', 'medico_demonstrativos', 'medico_movimentos', 'medico_documentos'
  ] loop
    execute format('drop trigger if exists medico_bloquear_reinicializacao on public.%I', t);
    execute format(
      'create trigger medico_bloquear_reinicializacao before insert or update or delete on public.%I for each row execute function public.bloquear_escrita_durante_reinicializacao()', t
    );
  end loop;
end $$;

create trigger medico_bloquear_alteracao_entrada before update or delete on public.medico_entradas
for each row execute function public.bloquear_escrita_durante_reinicializacao();

drop trigger if exists medico_classificar_reinicializacao on public.medico_entradas;
create trigger medico_classificar_reinicializacao before insert on public.medico_entradas
for each row execute function public.classificar_entrada_durante_reinicializacao();
drop trigger if exists medico_descartar_retry_antigo on public.medico_movimentos;
create trigger medico_descartar_retry_antigo before insert on public.medico_movimentos
for each row execute function public.descartar_retry_movimento_antigo();
drop trigger if exists medico_bloquear_geracao_obsoleta on public.medico_automacao_execucoes;
create trigger medico_bloquear_geracao_obsoleta before insert or update on public.medico_automacao_execucoes
for each row execute function public.bloquear_automacao_obsoleta();
drop trigger if exists medico_bloquear_geracao_obsoleta on public.medico_automacao_atividades;
create trigger medico_bloquear_geracao_obsoleta before insert or update on public.medico_automacao_atividades
for each row execute function public.bloquear_automacao_obsoleta();
drop trigger if exists medico_bloquear_config_durante_reinicializacao on public.medico_automacao_config;
create trigger medico_bloquear_config_durante_reinicializacao
before insert or update on public.medico_automacao_config for each row
execute function public.bloquear_config_automacao_durante_reinicializacao();

revoke execute on function public.bloquear_escrita_durante_reinicializacao() from public, anon, authenticated;
revoke execute on function public.classificar_entrada_durante_reinicializacao() from public, anon, authenticated;
revoke execute on function public.descartar_retry_movimento_antigo() from public, anon, authenticated;
revoke execute on function public.bloquear_automacao_obsoleta() from public, anon, authenticated;
revoke execute on function public.bloquear_config_automacao_durante_reinicializacao() from public, anon, authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('medico-backups', 'medico-backups', false, 41943040, array['application/json', 'application/octet-stream'])
on conflict (id) do update set public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;
-- A policy restritiva protege o bucket inclusive se houver policies permissivas no futuro.
create policy medico_backups_somente_backend on storage.objects as restrictive
  for all to anon, authenticated
  using (bucket_id <> 'medico-backups') with check (bucket_id <> 'medico-backups');

-- Abre a fronteira do reset. SHARE locks drenam INSERT/UPDATE/DELETE que já
-- estavam em voo; ao liberar os locks, os triggers passam a ver a operação.
create or replace function public.iniciar_reinicializacao_area_medica(
  p_user_id uuid, p_operacao_id uuid
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  v_existente public.medico_reinicializacoes%rowtype;
  v_estado text := 'inativa'; v_proxima timestamptz; v_geracao bigint := 0;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0));
  select * into v_existente from public.medico_reinicializacoes
   where id = p_operacao_id and user_id = p_user_id;
  if found then return to_jsonb(v_existente); end if;
  if exists (
    select 1 from public.medico_reinicializacoes where user_id = p_user_id
      and status in ('preparando', 'backup_concluido', 'limpando_arquivos')
  ) then raise exception 'reinicializacao_em_andamento' using errcode = '55000'; end if;

  lock table public.medico_cirurgias, public.medico_demonstrativos,
    public.medico_movimentos, public.medico_documentos, public.medico_entradas,
    public.medico_automacao_execucoes, public.medico_automacao_atividades in share mode;

  select estado, proxima_execucao_em, geracao into v_estado, v_proxima, v_geracao
    from public.medico_automacao_config where user_id = p_user_id for update;
  if not found then v_estado := 'inativa'; v_proxima := null; v_geracao := 0; end if;
  update public.medico_automacao_config set estado = 'pausada', proxima_execucao_em = null,
    lock_token = null, lock_expira_em = null, geracao = geracao + 1, updated_at = now()
   where user_id = p_user_id;
  insert into public.medico_reinicializacoes (
    id, user_id, automacao_estado_anterior,
    automacao_proxima_execucao_anterior, automacao_geracao
  ) values (p_operacao_id, p_user_id, v_estado, v_proxima, v_geracao);
  select * into v_existente from public.medico_reinicializacoes
   where id = p_operacao_id and user_id = p_user_id;
  return to_jsonb(v_existente);
end;
$$;

create or replace function public.reservar_reinicializacao_area_medica(
  p_user_id uuid, p_operacao_id uuid, p_lease_token uuid
) returns jsonb language sql security invoker set search_path = '' as $$
  update public.medico_reinicializacoes r
     set lease_token = p_lease_token, lease_expira_em = clock_timestamp() + interval '30 minutes',
         updated_at = clock_timestamp()
   where r.id = p_operacao_id and r.user_id = p_user_id
     and r.status in ('preparando', 'backup_concluido', 'limpando_arquivos')
     and (r.lease_expira_em is null or r.lease_expira_em < clock_timestamp())
  returning to_jsonb(r);
$$;

create or replace function public.renovar_lease_reinicializacao_area_medica(
  p_user_id uuid, p_operacao_id uuid, p_lease_token uuid
) returns boolean language sql security invoker set search_path = '' as $$
  with renovado as (
    update public.medico_reinicializacoes
       set lease_expira_em = clock_timestamp() + interval '30 minutes', updated_at = clock_timestamp()
     where id = p_operacao_id and user_id = p_user_id and lease_token = p_lease_token
       and lease_expira_em > clock_timestamp()
    returning id
  )
  select exists (select 1 from renovado);
$$;

create or replace function public.confirmar_backup_area_medica(
  p_user_id uuid, p_operacao_id uuid, p_lease_token uuid, p_sha256 text
) returns boolean language sql security invoker set search_path = '' as $$
  with confirmado as (
    update public.medico_reinicializacoes
       set status = 'backup_concluido',
           backup_caminho = p_user_id::text || '/' || p_operacao_id::text || '/' ||
             p_lease_token::text || '-manifesto.json',
           backup_sha256 = p_sha256, backup_verificado_em = clock_timestamp(),
           updated_at = clock_timestamp()
     where id = p_operacao_id and user_id = p_user_id and status = 'preparando'
       and lease_token = p_lease_token and lease_expira_em > clock_timestamp()
       and p_sha256 ~ '^[a-f0-9]{64}$'
    returning id
  )
  select exists (select 1 from confirmado);
$$;

create or replace function public.reiniciar_dados_area_medica(
  p_user_id uuid, p_operacao_id uuid, p_lease_token uuid
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  v_operacao public.medico_reinicializacoes%rowtype;
  v_contagens jsonb;
  v_cirurgias int; v_demonstrativos int; v_movimentos int; v_entradas int;
  v_documentos int; v_execucoes int; v_atividades int;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0));
  select * into v_operacao from public.medico_reinicializacoes
   where id = p_operacao_id and user_id = p_user_id and lease_token = p_lease_token
     and lease_expira_em > clock_timestamp() for update;
  if not found then raise exception 'operacao_nao_encontrada' using errcode = 'P0002'; end if;
  if v_operacao.status <> 'backup_concluido' or v_operacao.backup_caminho is null
    or v_operacao.backup_sha256 is null or v_operacao.backup_verificado_em is null then
    raise exception 'backup_nao_concluido' using errcode = 'P0001';
  end if;

  -- Visível só dentro desta transação, libera os DELETEs do próprio reset.
  update public.medico_reinicializacoes set status = 'limpando_arquivos', updated_at = now()
   where id = p_operacao_id and user_id = p_user_id;
  insert into public.medico_reinicializacao_arquivos (operacao_id, caminho)
    select distinct p_operacao_id, d.caminho from public.medico_documentos d
     where d.user_id = p_user_id and starts_with(d.caminho, p_user_id::text || '/')
       and not exists (
         select 1 from public.medico_documentos outro
          where outro.caminho = d.caminho and outro.user_id <> p_user_id
       );

  insert into public.medico_entrada_descartes (user_id, canal, origem_id)
    select user_id, canal, origem_id from public.medico_entradas
     where user_id = p_user_id and reinicializacao_id is distinct from p_operacao_id
    on conflict do nothing;
  insert into public.medico_movimento_descartes (user_id, origem, transacao_id, sentido)
    select user_id, origem, transacao_id, sentido from public.medico_movimentos
     where user_id = p_user_id on conflict do nothing;

  delete from public.medico_automacao_atividades where user_id = p_user_id;
  get diagnostics v_atividades = row_count;
  delete from public.medico_automacao_execucoes where user_id = p_user_id;
  get diagnostics v_execucoes = row_count;
  delete from public.medico_movimentos where user_id = p_user_id;
  get diagnostics v_movimentos = row_count;
  delete from public.medico_documentos where user_id = p_user_id;
  get diagnostics v_documentos = row_count;
  delete from public.medico_entradas
   where user_id = p_user_id and reinicializacao_id is distinct from p_operacao_id;
  get diagnostics v_entradas = row_count;
  delete from public.medico_cirurgias where user_id = p_user_id;
  get diagnostics v_cirurgias = row_count;
  delete from public.medico_demonstrativos where user_id = p_user_id;
  get diagnostics v_demonstrativos = row_count;
  update public.medico_config set ultimo_aviso_em = null, ultimo_lembrete_em = null, updated_at = now()
   where user_id = p_user_id;

  v_contagens = jsonb_build_object(
    'procedimentos', v_cirurgias, 'demonstrativos', v_demonstrativos,
    'registros_financeiros', v_movimentos, 'documentos', v_documentos,
    'entradas', v_entradas, 'execucoes_automacao', v_execucoes,
    'atividades_automacao', v_atividades
  );
  update public.medico_reinicializacoes set status = 'limpando_arquivos',
    contagens = v_contagens, updated_at = now()
   where id = p_operacao_id and user_id = p_user_id;
  return v_contagens;
end;
$$;

-- Finalização e restauração são uma única transação. A geração não regride.
create or replace function public.finalizar_reinicializacao_area_medica(
  p_user_id uuid, p_operacao_id uuid, p_lease_token uuid
) returns void language plpgsql security invoker set search_path = '' as $$
declare v_estado text; v_status text;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0));
  select status, automacao_estado_anterior into v_status, v_estado
    from public.medico_reinicializacoes where id = p_operacao_id and user_id = p_user_id
      and lease_token = p_lease_token and lease_expira_em > clock_timestamp() for update;
  if not found then raise exception 'operacao_nao_encontrada' using errcode = 'P0002'; end if;
  if v_status = 'concluida' then return; end if;
  if v_status <> 'limpando_arquivos' then raise exception 'limpeza_nao_concluida' using errcode = 'P0001'; end if;
  if exists (select 1 from public.medico_reinicializacao_arquivos where operacao_id = p_operacao_id) then
    raise exception 'limpeza_nao_concluida' using errcode = 'P0001';
  end if;
  update public.medico_reinicializacoes set status = 'concluida',
    concluida_em = now(), backup_expira_em = now() + interval '30 days', updated_at = now()
    where id = p_operacao_id and user_id = p_user_id;
  update public.medico_automacao_config set estado = v_estado,
    proxima_execucao_em = case when v_estado = 'ativa' then now() + interval '1 hour' else null end,
    lock_token = null, lock_expira_em = null, updated_at = now() where user_id = p_user_id;
end;
$$;

-- Só falhas anteriores à exclusão podem ser abortadas e restauradas.
create or replace function public.falhar_reinicializacao_area_medica(
  p_user_id uuid, p_operacao_id uuid, p_lease_token uuid, p_erro_codigo text
) returns void language plpgsql security invoker set search_path = '' as $$
declare v_estado text; v_status text;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0));
  select status, automacao_estado_anterior into v_status, v_estado
    from public.medico_reinicializacoes where id = p_operacao_id and user_id = p_user_id
      and lease_token = p_lease_token and lease_expira_em > clock_timestamp() for update;
  if not found or v_status in ('falhou', 'concluida') then return; end if;
  if v_status not in ('preparando', 'backup_concluido') then return; end if;
  update public.medico_reinicializacoes set status = 'falhou',
    erro_codigo = left(coalesce(p_erro_codigo, 'falha'), 80),
    backup_expira_em = now() + interval '1 hour', updated_at = now()
   where id = p_operacao_id and user_id = p_user_id;
  update public.medico_automacao_config set estado = v_estado,
    proxima_execucao_em = case when v_estado = 'ativa' then now() + interval '1 hour' else null end,
    lock_token = null, lock_expira_em = null, updated_at = now() where user_id = p_user_id;
end;
$$;

revoke execute on function public.iniciar_reinicializacao_area_medica(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.reservar_reinicializacao_area_medica(uuid, uuid, uuid) from public, anon, authenticated;
revoke execute on function public.renovar_lease_reinicializacao_area_medica(uuid, uuid, uuid) from public, anon, authenticated;
revoke execute on function public.confirmar_backup_area_medica(uuid, uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.reiniciar_dados_area_medica(uuid, uuid, uuid) from public, anon, authenticated;
revoke execute on function public.finalizar_reinicializacao_area_medica(uuid, uuid, uuid) from public, anon, authenticated;
revoke execute on function public.falhar_reinicializacao_area_medica(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.iniciar_reinicializacao_area_medica(uuid, uuid) to service_role;
grant execute on function public.reservar_reinicializacao_area_medica(uuid, uuid, uuid) to service_role;
grant execute on function public.renovar_lease_reinicializacao_area_medica(uuid, uuid, uuid) to service_role;
grant execute on function public.confirmar_backup_area_medica(uuid, uuid, uuid, text) to service_role;
grant execute on function public.reiniciar_dados_area_medica(uuid, uuid, uuid) to service_role;
grant execute on function public.finalizar_reinicializacao_area_medica(uuid, uuid, uuid) to service_role;
grant execute on function public.falhar_reinicializacao_area_medica(uuid, uuid, uuid, text) to service_role;
