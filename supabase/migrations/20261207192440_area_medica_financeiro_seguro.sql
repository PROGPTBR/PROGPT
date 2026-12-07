alter table public.medico_demonstrativos
  add column recebido_alocado numeric(14,2) not null default 0,
  add column ultimo_credito_em date;

alter table public.medico_banco add column refresh_reservado_ate timestamptz;

create table public.medico_alocacoes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  movimento_id uuid not null references public.medico_movimentos(id) on delete cascade,
  demonstrativo_id uuid not null references public.medico_demonstrativos(id) on delete cascade,
  valor numeric(14,2) not null check (valor > 0),
  creditado_em date not null,
  criado_em timestamptz not null default now(),
  estornado_em timestamptz
);
create unique index medico_alocacoes_ativas_idx
  on public.medico_alocacoes(movimento_id, demonstrativo_id) where estornado_em is null;
create index medico_alocacoes_nota_idx on public.medico_alocacoes(demonstrativo_id);
create index medico_alocacoes_user_idx on public.medico_alocacoes(user_id, criado_em desc);
alter table public.medico_alocacoes enable row level security;
revoke all on public.medico_alocacoes from public, anon, authenticated;
grant select, insert, update, delete on public.medico_alocacoes to service_role;

create function public.proteger_alocacoes_medicas() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if current_user in ('anon', 'authenticated') and (
    (tg_op = 'INSERT' and (new.recebido_alocado <> 0 or new.ultimo_credito_em is not null))
    or (tg_op = 'UPDATE' and
      (new.recebido_alocado, new.ultimo_credito_em) is distinct from (old.recebido_alocado, old.ultimo_credito_em))
  ) then
    raise exception 'alocacao_somente_servidor' using errcode = 'P0001';
  end if;
  if tg_op = 'UPDATE' and old.recebido_alocado > 0 and
    (new.pago_em, new.valor_pago, new.nota_liquido, new.valor_total)
      is distinct from (old.pago_em, old.valor_pago, old.nota_liquido, old.valor_total) then
    raise exception 'revise_as_alocacoes_primeiro' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
create trigger medico_proteger_alocacoes before insert or update on public.medico_demonstrativos
  for each row execute function public.proteger_alocacoes_medicas();

-- Cada confirmação/estorno é atômico. Um crédito pode ser dividido em várias
-- notas e uma nota pode receber vários créditos. O legado permanece separado.
create function public.conciliar_movimento_medico(
  p_user_id uuid, p_movimento_id uuid, p_partes jsonb, p_estorno uuid default null
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  movimento public.medico_movimentos%rowtype;
  nota public.medico_demonstrativos%rowtype;
  parte record;
  usado numeric;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 0));
  select * into movimento from public.medico_movimentos
    where id = p_movimento_id and user_id = p_user_id and sentido = 'entrada' for update;
  if not found or movimento.demonstrativo_id is not null then
    raise exception 'movimento_indisponivel' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.medico_reinicializacoes where user_id = p_user_id
    and status in ('preparando','backup_concluido','limpando_arquivos')) then
    raise exception 'reinicializacao_em_andamento' using errcode = 'P0001';
  end if;

  if p_estorno is not null then
    update public.medico_alocacoes set estornado_em = now()
      where id = p_estorno and user_id = p_user_id and movimento_id = p_movimento_id
        and estornado_em is null returning demonstrativo_id into nota.id;
    if not found then return false; end if;
    update public.medico_demonstrativos d set
      recebido_alocado = coalesce((select sum(a.valor) from public.medico_alocacoes a
        where a.demonstrativo_id = d.id and a.estornado_em is null), 0),
      ultimo_credito_em = (select max((m.data at time zone 'America/Sao_Paulo')::date)
        from public.medico_alocacoes a join public.medico_movimentos m on m.id = a.movimento_id
        where a.demonstrativo_id = d.id and a.estornado_em is null)
      where d.user_id = p_user_id and d.id = nota.id;
    return true;
  end if;
  if jsonb_typeof(p_partes) is distinct from 'array' or
    jsonb_array_length(p_partes) not between 1 and 50 then
    raise exception 'alocacoes_invalidas' using errcode = 'P0001';
  end if;
  select coalesce(sum(valor), 0) into usado from public.medico_alocacoes
    where movimento_id = movimento.id and estornado_em is null;
  for parte in select * from jsonb_to_recordset(p_partes) as p(demonstrativo_id uuid, valor numeric) order by demonstrativo_id loop
    select * into nota from public.medico_demonstrativos
      where id = parte.demonstrativo_id and user_id = p_user_id and not exemplo for update;
    if not found or nota.nota_emitida_em is null
      or (nota.pago_em is not null and nota.valor_pago is null)
      or (movimento.data at time zone 'America/Sao_Paulo')::date < nota.nota_emitida_em
      or parte.valor is null or parte.valor <= 0 or round(parte.valor, 2) <> parte.valor
      or usado + parte.valor > movimento.valor
      or nota.recebido_alocado + coalesce(case when nota.pago_em is not null then nota.valor_pago end,0) + parte.valor > coalesce(nota.nota_liquido, nota.valor_total) then
      raise exception 'alocacao_incompativel_com_saldo' using errcode = 'P0001';
    end if;
    insert into public.medico_alocacoes(user_id, movimento_id, demonstrativo_id, valor, creditado_em)
      values (p_user_id, movimento.id, nota.id, parte.valor, (movimento.data at time zone 'America/Sao_Paulo')::date);
    update public.medico_demonstrativos set recebido_alocado = recebido_alocado + parte.valor,
      ultimo_credito_em = greatest(ultimo_credito_em, (movimento.data at time zone 'America/Sao_Paulo')::date)
      where id = nota.id;
    usado := usado + parte.valor;
  end loop;
  return true;
end;
$$;
revoke execute on function public.conciliar_movimento_medico(uuid, uuid, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.conciliar_movimento_medico(uuid, uuid, jsonb, uuid) to service_role;

create table public.medico_extratos_importados (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  arquivo_hash text not null,
  origem text not null check (origem in ('ofx','csv')),
  ultimo_dia date not null,
  novos integer not null default 0,
  total integer not null,
  criado_em timestamptz not null default now(),
  unique(user_id, arquivo_hash)
);
alter table public.medico_extratos_importados enable row level security;
revoke all on public.medico_extratos_importados from public, anon, authenticated;
grant select, insert, update, delete on public.medico_extratos_importados to service_role;

create function public.importar_extrato_medico(
  p_user_id uuid, p_hash text, p_origem text, p_linhas jsonb
) returns integer language plpgsql security invoker set search_path = '' as $$
declare
  importacao uuid;
  v_novos integer;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 0));
  if exists (select 1 from public.medico_reinicializacoes where user_id = p_user_id
    and status in ('preparando','backup_concluido','limpando_arquivos')) then
    raise exception 'reinicializacao_em_andamento' using errcode = 'P0001';
  end if;
  insert into public.medico_extratos_importados(user_id, arquivo_hash, origem, ultimo_dia, total)
    select p_user_id, p_hash, p_origem, max(l.data), count(*)
      from jsonb_to_recordset(p_linhas) as l(data date)
    on conflict (user_id, arquivo_hash) do nothing returning id into importacao;
  if importacao is null then return 0; end if;
  if exists (
    select 1 from jsonb_to_recordset(p_linhas) as l(chave text, data date, valor numeric)
    join public.medico_movimentos m on m.user_id = p_user_id and m.origem = 'arquivo' and m.transacao_id = l.chave
    where m.valor <> abs(l.valor) or (m.data at time zone 'America/Sao_Paulo')::date <> l.data
      or (m.sentido = 'entrada') is distinct from (l.valor > 0)
  ) then raise exception 'identificador_bancario_divergente' using errcode = 'P0001'; end if;
  insert into public.medico_movimentos(user_id, origem, transacao_id, data, sentido, valor, descricao)
    select p_user_id, 'arquivo', l.chave, l.data::timestamp at time zone 'America/Sao_Paulo',
      case when l.valor > 0 then 'entrada' else 'saida' end, abs(l.valor), l.descricao
    from jsonb_to_recordset(p_linhas) as l(chave text, data date, valor numeric, descricao text)
    on conflict (user_id, origem, transacao_id, sentido) do nothing;
  get diagnostics v_novos = row_count;
  update public.medico_extratos_importados set novos = v_novos where id = importacao;
  return v_novos;
end;
$$;
revoke execute on function public.importar_extrato_medico(uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.importar_extrato_medico(uuid, text, text, jsonb) to service_role;

create function public.limpar_importacoes_no_reset_medico() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  delete from public.medico_extratos_importados where user_id = new.user_id;
  return new;
end;
$$;
create trigger medico_reset_extratos after update of status on public.medico_reinicializacoes
  for each row when (old.status = 'backup_concluido' and new.status = 'limpando_arquivos')
  execute function public.limpar_importacoes_no_reset_medico();
