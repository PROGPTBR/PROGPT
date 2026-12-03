-- Gerenciamento seguro dos dados operacionais da Área Médica.
-- O backup fica em bucket privado; a operação relacional é atômica e o
-- registro da operação permite retomar a limpeza do Storage sem repetir
-- exclusões ou perder o estado anterior das automações.

create table if not exists medico_reinicializacoes (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'preparando'
    check (status in ('preparando', 'backup_concluido', 'limpando_arquivos', 'concluida', 'falhou')),
  automacao_estado_anterior text not null default 'inativa'
    check (automacao_estado_anterior in ('inativa', 'ativa', 'pausada')),
  backup_caminho text,
  backup_expira_em timestamptz,
  arquivos jsonb not null default '[]'::jsonb,
  contagens jsonb not null default '{}'::jsonb,
  erro_codigo text not null default '',
  iniciada_em timestamptz not null default now(),
  concluida_em timestamptz,
  updated_at timestamptz not null default now()
);

create unique index if not exists medico_reinicializacoes_ativa_idx
  on medico_reinicializacoes(user_id)
  where status in ('preparando', 'backup_concluido', 'limpando_arquivos');
create index if not exists medico_reinicializacoes_user_idx
  on medico_reinicializacoes(user_id, iniciada_em desc);

alter table medico_reinicializacoes enable row level security;
-- Sem policies: somente o backend com service-role acessa as operações.

alter table medico_entradas
  add column if not exists preservar_reinicializacao boolean not null default false;

-- Webhooks, retries e jobs antigos não podem recriar dados enquanto o snapshot
-- está sendo removido. A caixa de entrada fica fora do bloqueio porque recebe
-- e marca separadamente e-mails/WhatsApp novos para processamento posterior.
create or replace function bloquear_escrita_durante_reinicializacao()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.medico_reinicializacoes
     where user_id = new.user_id
       and status in ('preparando', 'backup_concluido', 'limpando_arquivos')
  ) then
    raise exception 'reinicializacao_em_andamento' using errcode = '55000';
  end if;
  return new;
end;
$$;

do $$
declare t text;
begin
  foreach t in array array['medico_cirurgias', 'medico_demonstrativos', 'medico_movimentos', 'medico_documentos'] loop
    execute format('drop trigger if exists medico_bloquear_reinicializacao on public.%I', t);
    execute format(
      'create trigger medico_bloquear_reinicializacao before insert or update on public.%I for each row execute function public.bloquear_escrita_durante_reinicializacao()',
      t
    );
  end loop;
end $$;

revoke execute on function bloquear_escrita_durante_reinicializacao() from public, anon, authenticated;

insert into storage.buckets (id, name, public, file_size_limit)
values ('medico-backups', 'medico-backups', false, 1073741824)
on conflict (id) do update set public = false;

create or replace function reiniciar_dados_area_medica(
  p_user_id uuid,
  p_operacao_id uuid
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_status text;
  v_contagens jsonb;
  v_cirurgias int;
  v_demonstrativos int;
  v_movimentos int;
  v_entradas int;
  v_documentos int;
  v_execucoes int;
  v_atividades int;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0));

  select status, contagens
    into v_status, v_contagens
    from public.medico_reinicializacoes
   where id = p_operacao_id and user_id = p_user_id
   for update;

  if not found then
    raise exception 'operacao_nao_encontrada' using errcode = 'P0002';
  end if;
  if v_status in ('limpando_arquivos', 'concluida') then
    return v_contagens;
  end if;
  if v_status <> 'backup_concluido' then
    raise exception 'backup_nao_concluido' using errcode = 'P0001';
  end if;

  -- Cancela leases antigos sem apagar a configuração/agendamento do médico.
  update public.medico_automacao_config
     set estado = 'pausada', proxima_execucao_em = null,
         lock_token = null, lock_expira_em = null, updated_at = now()
   where user_id = p_user_id;

  delete from public.medico_automacao_atividades where user_id = p_user_id;
  get diagnostics v_atividades = row_count;
  delete from public.medico_automacao_execucoes where user_id = p_user_id;
  get diagnostics v_execucoes = row_count;
  delete from public.medico_movimentos where user_id = p_user_id;
  get diagnostics v_movimentos = row_count;
  delete from public.medico_documentos where user_id = p_user_id;
  get diagnostics v_documentos = row_count;
  delete from public.medico_entradas
   where user_id = p_user_id and preservar_reinicializacao = false;
  get diagnostics v_entradas = row_count;
  update public.medico_entradas set preservar_reinicializacao = false
   where user_id = p_user_id and preservar_reinicializacao = true;
  delete from public.medico_cirurgias where user_id = p_user_id;
  get diagnostics v_cirurgias = row_count;
  delete from public.medico_demonstrativos where user_id = p_user_id;
  get diagnostics v_demonstrativos = row_count;

  update public.medico_config
     set ultimo_aviso_em = null, ultimo_lembrete_em = null, updated_at = now()
   where user_id = p_user_id;

  v_contagens = jsonb_build_object(
    'procedimentos', v_cirurgias,
    'demonstrativos', v_demonstrativos,
    'registros_financeiros', v_movimentos,
    'documentos', v_documentos,
    'entradas', v_entradas,
    'execucoes_automacao', v_execucoes,
    'atividades_automacao', v_atividades
  );

  update public.medico_reinicializacoes
     set status = 'limpando_arquivos', contagens = v_contagens,
         updated_at = now()
   where id = p_operacao_id and user_id = p_user_id;
  return v_contagens;
end;
$$;

revoke execute on function reiniciar_dados_area_medica(uuid, uuid) from public, anon, authenticated;
grant execute on function reiniciar_dados_area_medica(uuid, uuid) to service_role;
