alter table public.medico_hospitais add column pedido_nota_automatico boolean not null default false;

create table public.medico_outbox (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  demonstrativo_id uuid not null references public.medico_demonstrativos(id) on delete cascade,
  acao text not null check (acao = 'pedido_nota'),
  status text not null default 'pendente' check (status in ('pendente','processando','enviado','falhou','revisao')),
  tentativas integer not null default 0,
  proxima_em timestamptz not null default now(),
  iniciado_em timestamptz,
  provedor_id text,
  criado_em timestamptz not null default now(),
  unique (user_id, demonstrativo_id, acao)
);
create index medico_outbox_fila_idx on public.medico_outbox(user_id, proxima_em) where status = 'pendente';
alter table public.medico_outbox enable row level security;
revoke all on public.medico_outbox from public, anon, authenticated;
grant select, insert, update, delete on public.medico_outbox to service_role;

create function public.confirmar_pedido_nota_medico(p_user_id uuid, p_id uuid, p_provedor_id text)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare nota uuid;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 0));
  update public.medico_outbox set status = 'enviado', provedor_id = p_provedor_id
    where user_id = p_user_id and id = p_id and status in ('processando', 'revisao') returning demonstrativo_id into nota;
  if not found then return false; end if;
  update public.medico_demonstrativos set nota_pedida_em =
    coalesce(nota_pedida_em, (now() at time zone 'America/Sao_Paulo')::date)
    where user_id = p_user_id and id = nota;
  return true;
end;
$$;
revoke execute on function public.confirmar_pedido_nota_medico(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.confirmar_pedido_nota_medico(uuid, uuid, text) to service_role;

create function public.confirmar_nota_recebida_medica(
  p_user_id uuid, p_entrada_id uuid, p_documento_id uuid,
  p_numero text, p_emitida_em date, p_total numeric, p_liquido numeric
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  entrada public.medico_entradas%rowtype;
  nota public.medico_demonstrativos%rowtype;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 0));
  if exists (select 1 from public.medico_reinicializacoes where user_id = p_user_id
    and status in ('preparando','backup_concluido','limpando_arquivos')) then return false; end if;
  select * into entrada from public.medico_entradas
    where id = p_entrada_id and user_id = p_user_id and canal = 'email'
      and tratado_em is null and processar_em is null for update;
  if not found or not entrada.autenticacao_consultada or entrada.remetente_verificado is null
    or entrada.leitura->>'tipo' is distinct from 'nota'
    or not exists (select 1 from public.medico_config where user_id = p_user_id
      and lower(trim(contador_email)) = entrada.remetente_verificado)
    or not (entrada.anexos_guardados @> jsonb_build_array(jsonb_build_object('id',p_documento_id,'tipo','nota'))) then
    return false;
  end if;
  select * into nota from public.medico_demonstrativos
    where user_id = p_user_id and not exemplo and tipo = 'hospital'
      and id::text = entrada.leitura->>'demonstrativoSugerido' for update;
  if not found or nota.nota_pedida_em is null or nota.nota_emitida_em is not null or nota.nota_numero <> ''
    or p_emitida_em is null or p_emitida_em > (now() at time zone 'America/Sao_Paulo')::date
    or p_total is distinct from nota.valor_total or p_total <= 0
    or (p_liquido is not null and (p_liquido <= 0 or p_liquido > p_total or round(p_liquido,2) <> p_liquido))
    or length(trim(coalesce(p_numero,''))) not between 1 and 60 then return false; end if;
  update public.medico_documentos set tipo = 'nota', demonstrativo_id = nota.id
    where user_id = p_user_id and id = p_documento_id and demonstrativo_id is null
      and mime in ('application/pdf','text/xml','application/xml');
  if not found then return false; end if;
  update public.medico_demonstrativos set nota_numero = trim(p_numero),
    nota_emitida_em = p_emitida_em, nota_liquido = p_liquido where id = nota.id and user_id = p_user_id;
  update public.medico_entradas set tratado_em = now() where id = entrada.id and user_id = p_user_id;
  return true;
end;
$$;
revoke execute on function public.confirmar_nota_recebida_medica(uuid, uuid, uuid, text, date, numeric, numeric)
  from public, anon, authenticated;
grant execute on function public.confirmar_nota_recebida_medica(uuid, uuid, uuid, text, date, numeric, numeric)
  to service_role;
