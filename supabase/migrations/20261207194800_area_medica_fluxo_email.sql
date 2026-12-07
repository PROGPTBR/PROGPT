alter table public.medico_hospitais
  add column encaminhar_nota_auto boolean not null default false,
  add column cobrar_auto boolean not null default false,
  add column cobrar_tolerancia integer not null default 1 check (cobrar_tolerancia between 1 and 60),
  add column cobrar_intervalo integer not null default 7 check (cobrar_intervalo between 1 and 90),
  add column cobrar_limite integer not null default 3 check (cobrar_limite between 1 and 10),
  add column cobrar_modelo text not null default '' check (length(cobrar_modelo) <= 2000),
  add column contador_prazo integer not null default 3 check (contador_prazo between 1 and 60),
  add column contador_intervalo integer not null default 7 check (contador_intervalo between 1 and 90),
  add column contador_limite integer not null default 2 check (contador_limite between 0 and 10);

alter table public.medico_demonstrativos
  add column contestacao_aberta boolean not null default false,
  add column vencimento_em date,
  add column chave_fiscal text;
create unique index medico_nota_chave_fiscal_idx on public.medico_demonstrativos(user_id,chave_fiscal)
  where chave_fiscal is not null;

alter table public.medico_outbox
  drop constraint medico_outbox_acao_check,
  drop constraint medico_outbox_status_check,
  drop constraint medico_outbox_user_id_demonstrativo_id_acao_key,
  add column rodada integer not null default 1 check (rodada > 0),
  alter column demonstrativo_id drop not null,
  add column hospital_id uuid references public.medico_hospitais(id) on delete cascade,
  add column referencia text,
  add column destinatario text,
  add column enviado_em timestamptz,
  add constraint medico_outbox_acao_check check (acao in ('pedido_nota','envio_nota','lembrete_contador','cobranca_pagamento','cobranca_demonstrativo','cobranca_divergencia')),
  add constraint medico_outbox_status_check check (status in ('pendente','processando','enviado','falhou','revisao','cancelado')),
  add unique (user_id, demonstrativo_id, acao, rodada),
  add unique (user_id, hospital_id, referencia, acao, rodada),
  add constraint medico_outbox_escopo_check check (
    (acao = 'cobranca_demonstrativo' and demonstrativo_id is null and hospital_id is not null and referencia is not null)
    or (acao <> 'cobranca_demonstrativo' and demonstrativo_id is not null and hospital_id is null and referencia is null)
  );

alter table public.medico_entradas
  add column referencia_outbox uuid references public.medico_outbox(id) on delete set null,
  add column cabecalhos_medicos jsonb;
create index medico_entradas_outbox_idx on public.medico_entradas(referencia_outbox) where referencia_outbox is not null;

alter table public.medico_extratos_importados
  add column cobertura_inicio date,
  add column cobertura_fim date,
  add column cobertura_confirmada_em timestamptz,
  add constraint medico_extrato_periodo check (
    (cobertura_inicio is null and cobertura_fim is null)
    or (cobertura_inicio is not null and cobertura_fim is not null and cobertura_inicio <= ultimo_dia and cobertura_fim >= ultimo_dia)
  );

-- Contas sem uma conferência independente da cobertura não são elegíveis.
create function public.saldo_cobravel_medico(p_user_id uuid, p_nota uuid)
returns numeric language sql stable security invoker set search_path = '' as $$
  select coalesce(d.nota_liquido,d.valor_total) - d.recebido_alocado - coalesce(d.valor_pago,0)
  from public.medico_demonstrativos d join public.medico_hospitais h on h.id = d.hospital_id and h.user_id = d.user_id
  where d.id = p_nota and d.user_id = p_user_id and d.tipo = 'hospital'
    and h.cobrar_auto and not d.exemplo and not h.exemplo and not d.contestacao_aberta
    and d.nota_enviada_em is not null and (d.pago_em is null or d.valor_pago is not null)
    and coalesce(d.vencimento_em,d.nota_enviada_em + h.prazo_pagamento_dias) + h.cobrar_tolerancia <= (now() at time zone 'America/Sao_Paulo')::date
    and coalesce(d.nota_liquido,d.valor_total) > d.recebido_alocado + coalesce(d.valor_pago,0)
    and exists (
      select 1 from public.medico_extratos_importados e
      where e.user_id = d.user_id and e.cobertura_inicio <= d.nota_enviada_em
        and e.cobertura_fim >= (now() at time zone 'America/Sao_Paulo')::date - 1
        and e.cobertura_confirmada_em >= now() - interval '24 hours'
        and not exists (select 1 from public.medico_extratos_importados recente
          where recente.user_id = e.user_id and recente.criado_em > e.cobertura_confirmada_em)
    )
    and not exists (
      select 1 from public.medico_movimentos m
      where m.user_id = d.user_id and m.sentido = 'entrada' and m.demonstrativo_id is null
        and m.data >= d.nota_enviada_em::timestamp at time zone 'America/Sao_Paulo'
        and m.valor > coalesce((select sum(a.valor) from public.medico_alocacoes a
          where a.movimento_id = m.id and a.estornado_em is null),0)
    )
    and not exists (
      select 1 from public.medico_entradas e
      where e.user_id = d.user_id and e.canal = 'email' and e.tratado_em is null
        and e.recebido_em >= d.nota_enviada_em::timestamp at time zone 'America/Sao_Paulo'
        and (e.remetente_verificado in (lower(trim(h.email)),h.email_notas,h.email_cobrancas,h.email_financeiro)
          or e.remetente_verificado = any(h.emails_demonstrativos))
    );
$$;
revoke execute on function public.saldo_cobravel_medico(uuid,uuid) from public, anon, authenticated;
grant execute on function public.saldo_cobravel_medico(uuid,uuid) to service_role;

create function public.cancelar_cobranca_medica_quitada() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if coalesce(new.nota_liquido, new.valor_total) <= new.recebido_alocado + coalesce(new.valor_pago,0)
     or new.contestacao_aberta then
    update public.medico_outbox set status = 'cancelado'
      where user_id = new.user_id and demonstrativo_id = new.id
        and acao = 'cobranca_pagamento' and status = 'pendente';
  elsif old.contestacao_aberta and not new.contestacao_aberta then
    update public.medico_outbox set status = 'pendente'
      where user_id = new.user_id and demonstrativo_id = new.id
        and acao = 'cobranca_pagamento' and status = 'cancelado';
  end if;
  return new;
end;
$$;
-- Também reage a mudanças feitas pelas RPCs de conciliação já existentes.
create trigger medico_cancelar_cobranca_quitada after update of recebido_alocado, valor_pago, contestacao_aberta
  on public.medico_demonstrativos for each row
  when (current_user = 'service_role' or current_user = 'postgres')
  execute function public.cancelar_cobranca_medica_quitada();

create function public.confirmar_envio_outbox_medico(p_user_id uuid, p_id uuid, p_provedor_id text)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  mensagem public.medico_outbox%rowtype;
  hoje date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text,0));
  update public.medico_outbox set status = 'enviado', provedor_id = p_provedor_id, enviado_em = now()
    where id = p_id and user_id = p_user_id and status in ('processando','revisao')
      and acao <> 'pedido_nota' returning * into mensagem;
  if not found then return false; end if;
  if mensagem.acao = 'envio_nota' then
    update public.medico_demonstrativos d
      set nota_enviada_em = coalesce(d.nota_enviada_em,hoje),
          vencimento_em = coalesce(d.vencimento_em,hoje + h.prazo_pagamento_dias)
      from public.medico_hospitais h
      where d.id = mensagem.demonstrativo_id and d.user_id = p_user_id
        and h.id = d.hospital_id and h.user_id = p_user_id;
  end if;
  return true;
end;
$$;
revoke execute on function public.confirmar_envio_outbox_medico(uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.confirmar_envio_outbox_medico(uuid,uuid,text) to service_role;

create function public.vincular_nota_fiscal_verificada(
  p_user_id uuid, p_entrada uuid, p_documento uuid, p_numero text, p_data date,
  p_total numeric, p_liquido numeric, p_chave text
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  v_nota uuid;
begin
  if p_chave is null or p_chave !~ '^[0-9]{50}$' then return false; end if;
  if not public.confirmar_nota_recebida_medica(p_user_id,p_entrada,p_documento,p_numero,p_data,p_total,p_liquido)
    then return false; end if;
  select demonstrativo_id into strict v_nota from public.medico_documentos where id = p_documento and user_id = p_user_id;
  update public.medico_demonstrativos set chave_fiscal = p_chave where id = v_nota and user_id = p_user_id;
  return true;
end;
$$;
revoke execute on function public.vincular_nota_fiscal_verificada(uuid,uuid,uuid,text,date,numeric,numeric,text)
  from public, anon, authenticated;
grant execute on function public.vincular_nota_fiscal_verificada(uuid,uuid,uuid,text,date,numeric,numeric,text) to service_role;

create function public.registrar_resposta_outbox_medico(
  p_user_id uuid, p_entrada uuid, p_outbox uuid, p_lease timestamptz
) returns text language plpgsql security invoker set search_path = '' as $$
declare
  v_acao text;
  v_nota uuid;
  v_email text;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text,0));
  select e.remetente_verificado into v_email from public.medico_entradas e
    where e.user_id = p_user_id and e.id = p_entrada and e.canal = 'email' and e.tratado_em is null
      and e.processar_em = p_lease and e.autenticacao_consultada for update;
  if not found or v_email is null then return null; end if;
  select o.acao,o.demonstrativo_id into v_acao,v_nota from public.medico_outbox o
    where o.id = p_outbox and o.user_id = p_user_id and o.status = 'enviado'
      and (o.destinatario = v_email or (o.acao = 'pedido_nota' and o.destinatario is null and exists (
        select 1 from public.medico_config c where c.user_id = p_user_id and lower(trim(c.contador_email)) = v_email
      )) or (o.acao in ('envio_nota','cobranca_pagamento','cobranca_divergencia','cobranca_demonstrativo') and exists (
        select 1 from public.medico_hospitais h where h.user_id = p_user_id
          and h.id = coalesce(o.hospital_id, (select d.hospital_id from public.medico_demonstrativos d where d.id = o.demonstrativo_id and d.user_id = p_user_id))
          and (v_email in (lower(trim(h.email)),h.email_notas,h.email_cobrancas,h.email_financeiro)
            or v_email = any(h.emails_demonstrativos))
      )));
  if not found then return null; end if;
  update public.medico_entradas set referencia_outbox = p_outbox where id = p_entrada and user_id = p_user_id;
  if v_acao in ('envio_nota','cobranca_pagamento','cobranca_divergencia') then
    update public.medico_demonstrativos set contestacao_aberta = true where id = v_nota and user_id = p_user_id;
  end if;
  return v_acao;
end;
$$;
revoke execute on function public.registrar_resposta_outbox_medico(uuid,uuid,uuid,timestamptz) from public, anon, authenticated;
grant execute on function public.registrar_resposta_outbox_medico(uuid,uuid,uuid,timestamptz) to service_role;

alter table public.medico_extratos_importados add column primeiro_dia date;
alter table public.medico_movimentos add column formato_extrato text;
alter table public.medico_extratos_importados add constraint medico_extrato_cobertura_completa
  check (primeiro_dia is null or cobertura_inicio is null or cobertura_inicio <= primeiro_dia);

-- Colisão entre formatos ou canais vai para conferência. O mesmo valor em
-- dois lançamentos do mesmo formato continua permitido com IDs distintos.
create or replace function public.importar_extrato_medico(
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
  insert into public.medico_extratos_importados(user_id, arquivo_hash, origem, primeiro_dia, ultimo_dia, total)
    select p_user_id, p_hash, p_origem, min(l.data), max(l.data), count(*)
      from jsonb_to_recordset(p_linhas) as l(data date)
    on conflict (user_id, arquivo_hash) do nothing returning id into importacao;
  if importacao is null then return 0; end if;
  if exists (
    select 1 from jsonb_to_recordset(p_linhas) as l(chave text, data date, valor numeric)
    join public.medico_movimentos m on m.user_id = p_user_id and m.origem = 'arquivo' and m.transacao_id = l.chave
    where m.valor <> abs(l.valor) or (m.data at time zone 'America/Sao_Paulo')::date <> l.data
      or (m.sentido = 'entrada') is distinct from (l.valor > 0)
  ) then raise exception 'identificador_bancario_divergente' using errcode = 'P0001'; end if;
  if exists (
    select 1 from jsonb_to_recordset(p_linhas) as l(chave text, data date, valor numeric, descricao text)
    join public.medico_movimentos m on m.user_id = p_user_id and m.transacao_id <> l.chave
      and m.valor = abs(l.valor) and m.sentido = case when l.valor > 0 then 'entrada' else 'saida' end
      and (m.data at time zone 'America/Sao_Paulo')::date = l.data
      and lower(trim(m.descricao)) = lower(trim(l.descricao))
      and m.formato_extrato is distinct from p_origem
  ) then raise exception 'possivel_duplicidade_entre_fontes' using errcode = 'P0001'; end if;
  insert into public.medico_movimentos(user_id, origem, transacao_id, data, sentido, valor, descricao, formato_extrato)
    select p_user_id, 'arquivo', l.chave, l.data::timestamp at time zone 'America/Sao_Paulo',
      case when l.valor > 0 then 'entrada' else 'saida' end, abs(l.valor), l.descricao, p_origem
    from jsonb_to_recordset(p_linhas) as l(chave text, data date, valor numeric, descricao text)
    on conflict (user_id, origem, transacao_id, sentido) do nothing;
  get diagnostics v_novos = row_count;
  update public.medico_extratos_importados set novos = v_novos where id = importacao;
  return v_novos;
end;
$$;
