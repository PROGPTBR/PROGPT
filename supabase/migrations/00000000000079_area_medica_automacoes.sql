-- Área Médica: estado, execuções e atividades das automações.
-- O agendador usa um lease por médico para impedir concorrência entre
-- réplicas/processos. As tabelas não guardam conteúdo de e-mails, pacientes,
-- tokens ou credenciais: somente contagens e mensagens operacionais curtas.

create table if not exists medico_automacao_config (
  user_id uuid primary key references auth.users(id) on delete cascade,
  estado text not null default 'inativa' check (estado in ('inativa', 'ativa', 'pausada')),
  proxima_execucao_em timestamptz,
  ultima_execucao_em timestamptz,
  ultimo_resultado text check (ultimo_resultado in ('sucesso', 'erro')),
  ultimo_resumo jsonb not null default '{}'::jsonb,
  ultimo_erro text not null default '',
  lock_token uuid,
  lock_expira_em timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists medico_automacao_config_fila_idx
  on medico_automacao_config(proxima_execucao_em)
  where estado = 'ativa';

create table if not exists medico_automacao_execucoes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  origem text not null check (origem in ('manual', 'agendada')),
  status text not null check (status in ('executando', 'sucesso', 'erro')),
  iniciada_em timestamptz not null default now(),
  finalizada_em timestamptz,
  resumo text not null default '',
  erro text not null default ''
);

create index if not exists medico_automacao_execucoes_user_idx
  on medico_automacao_execucoes(user_id, iniciada_em desc);

create table if not exists medico_automacao_atividades (
  id uuid primary key default gen_random_uuid(),
  execucao_id uuid not null references medico_automacao_execucoes(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  automacao text not null,
  descricao text not null,
  resultado text not null,
  status text not null check (status in ('sucesso', 'atencao', 'indisponivel', 'erro')),
  created_at timestamptz not null default now()
);

create index if not exists medico_automacao_atividades_user_idx
  on medico_automacao_atividades(user_id, created_at desc);

alter table medico_automacao_config enable row level security;
alter table medico_automacao_execucoes enable row level security;
alter table medico_automacao_atividades enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where tablename = 'medico_automacao_config' and policyname = 'medico_automacao_config_owner') then
    create policy medico_automacao_config_owner on medico_automacao_config for select to authenticated using (user_id = auth.uid());
  end if;
  if not exists (select 1 from pg_policies where tablename = 'medico_automacao_execucoes' and policyname = 'medico_automacao_execucoes_owner') then
    create policy medico_automacao_execucoes_owner on medico_automacao_execucoes for select to authenticated using (user_id = auth.uid());
  end if;
  if not exists (select 1 from pg_policies where tablename = 'medico_automacao_atividades' and policyname = 'medico_automacao_atividades_owner') then
    create policy medico_automacao_atividades_owner on medico_automacao_atividades for select to authenticated using (user_id = auth.uid());
  end if;
end $$;
