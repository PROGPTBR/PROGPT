alter table public.medico_hospitais add column prazo_demonstrativo_fonte text not null default ''
  check (length(prazo_demonstrativo_fonte) <= 240);
alter table public.medico_demonstrativos add column conferencia_hospitalar jsonb not null default '{}'::jsonb
  check (jsonb_typeof(conferencia_hospitalar) = 'object');

create function medico_interno.invalidar_prazo_demonstrativo_medico() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if (new.demonstrativo_meses,new.demonstrativo_dia) is distinct from (old.demonstrativo_meses,old.demonstrativo_dia)
     and new.prazo_demonstrativo_fonte is not distinct from old.prazo_demonstrativo_fonte then
    new.prazo_demonstrativo_fonte := '';
  end if;
  return new;
end
$$;
revoke execute on function medico_interno.invalidar_prazo_demonstrativo_medico() from public, anon, authenticated;
grant execute on function medico_interno.invalidar_prazo_demonstrativo_medico() to service_role;
create trigger medico_invalidar_prazo_demonstrativo before update of demonstrativo_meses,demonstrativo_dia
  on public.medico_hospitais for each row execute function medico_interno.invalidar_prazo_demonstrativo_medico();

create function medico_interno.contexto_cobranca(
  d public.medico_demonstrativos, h public.medico_hospitais
) returns jsonb language sql immutable security invoker set search_path = '' as $$
  select jsonb_build_array(d.hospital_id,h.cnpj,h.razao_social,
    lower(trim(coalesce(nullif(h.email_cobrancas,''),h.email_financeiro))),
    d.referencia,d.recebido_em,d.valor_total,d.itens,d.nota_numero,
    d.nota_emitida_em,d.nota_enviada_em,d.nota_liquido,d.chave_fiscal,d.entrada_origem_id)
$$;

create function public.confirmar_condicao_hospitalar_medica(
  p_user_id uuid, p_id uuid, p_confirmacao jsonb
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  d public.medico_demonstrativos%rowtype;
  h public.medico_hospitais%rowtype;
  v_tipo text := p_confirmacao->>'tipo';
  fonte text := trim(p_confirmacao->>'fonte');
  marco text := p_confirmacao->>'marco';
  inicio date := (p_confirmacao->>'data_marco')::date;
  vence date := (p_confirmacao->>'vencimento')::date;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text,0));
  select * into d from public.medico_demonstrativos
    where user_id=p_user_id and id=p_id and not exemplo and public.medico_demonstrativos.tipo='hospital' for no key update;
  if not found or v_tipo is null or v_tipo not in ('pagamento','divergencia') then return false; end if;
  if exists (select 1 from public.medico_outbox where user_id=p_user_id and demonstrativo_id=p_id
      and acao in ('cobranca_pagamento','cobranca_divergencia') and status='processando' and despacho_em is not null) then
    return false;
  end if;
  if p_confirmacao->>'revogar'='true' then
    update public.medico_demonstrativos set conferencia_hospitalar=conferencia_hospitalar-v_tipo
      where user_id=p_user_id and id=p_id;
    return true;
  end if;
  select * into h from public.medico_hospitais where user_id=p_user_id and id=d.hospital_id and not exemplo for share;
  if not found or fonte is null or length(fonte) not between 3 and 240
     or d.conferencia_documental or d.contestacao_aberta
     or nullif(trim(coalesce(nullif(h.email_cobrancas,''),h.email_financeiro)),'') is null then return false; end if;
  if v_tipo='pagamento' then
    if marco is null or marco not in ('envio','aceite','protocolo','outro') or inicio is null
        or vence is null or vence < inicio or d.nota_enviada_em is null or inicio < d.nota_enviada_em
        or (marco='envio' and inicio<>d.nota_enviada_em)
        or inicio > (statement_timestamp() at time zone 'America/Sao_Paulo')::date
        or d.nota_emitida_em is null or nullif(d.nota_numero,'') is null
        or not exists (select 1 from public.medico_nota_evidencias e
          where e.user_id=p_user_id and e.demonstrativo_id=p_id)
        or not exists (select 1 from public.medico_outbox o where o.user_id=p_user_id
          and o.demonstrativo_id=p_id and o.acao='envio_nota' and o.status='enviado'
          and (o.enviado_em at time zone 'America/Sao_Paulo')::date=d.nota_enviada_em)
        then return false; end if;
  elsif (p_confirmacao->>'motivo') is null or (p_confirmacao->>'motivo') not in ('valor','glosa','parcial','procedimento') then
    return false;
  end if;
  update public.medico_demonstrativos set
    conferencia_hospitalar=jsonb_set(conferencia_hospitalar,array[v_tipo],p_confirmacao ||
      jsonb_build_object('confirmado_em',clock_timestamp(),'contexto',medico_interno.contexto_cobranca(d,h))),
    vencimento_em=case when v_tipo='pagamento' then vence else vencimento_em end
    where user_id=p_user_id and id=p_id;
  return true;
end
$$;

revoke execute on function medico_interno.contexto_cobranca(public.medico_demonstrativos,public.medico_hospitais),
  public.confirmar_condicao_hospitalar_medica(uuid,uuid,jsonb) from public, anon, authenticated;
grant execute on function medico_interno.contexto_cobranca(public.medico_demonstrativos,public.medico_hospitais),
  public.confirmar_condicao_hospitalar_medica(uuid,uuid,jsonb) to service_role;

create or replace function public.autorizar_despacho_cobranca_medica(
  p_user_id uuid, p_id uuid, p_reserva uuid, p_destinatario text, p_saldo_centavos bigint
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  v_nota_id uuid;
  v_nota public.medico_demonstrativos%rowtype;
  v_fila public.medico_outbox%rowtype;
  v_hospital public.medico_hospitais%rowtype;
  v_saldo numeric;
  v_cancelar boolean;
  v_conferencia jsonb;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 0));
  select demonstrativo_id into v_nota_id from public.medico_outbox
    where id = p_id and user_id = p_user_id and acao in ('cobranca_pagamento','cobranca_divergencia');
  if not found then return false; end if;

  select * into v_nota from public.medico_demonstrativos
    where id = v_nota_id and user_id = p_user_id for no key update;
  if not found then return false; end if;
  select * into v_fila from public.medico_outbox where id = p_id and user_id = p_user_id
    and status = 'processando' and reserva_token = p_reserva and despacho_em is null for update;
  if not found then return false; end if;

  select * into v_hospital from public.medico_hospitais
    where id = v_nota.hospital_id and user_id = p_user_id for share;
  v_conferencia := v_nota.conferencia_hospitalar->(case when v_fila.acao='cobranca_pagamento' then 'pagamento' else 'divergencia' end);
  v_cancelar := v_nota.contestacao_aberta or (v_nota.pago_em is not null and v_nota.valor_pago is null)
    or coalesce(v_nota.nota_liquido, v_nota.valor_total) <= v_nota.recebido_alocado + coalesce(v_nota.valor_pago,0);
  if v_fila.acao = 'cobranca_pagamento' then
    v_saldo := public.saldo_cobravel_medico(p_user_id, v_nota_id);
  end if;

  if v_cancelar or v_nota.exemplo or v_nota.tipo <> 'hospital' or v_hospital.id is null
    or v_hospital.exemplo or not v_hospital.cobrar_auto or v_fila.rodada > v_hospital.cobrar_limite
    or v_nota.conferencia_documental
    or v_conferencia->'contexto' is distinct from medico_interno.contexto_cobranca(v_nota,v_hospital)
    or exists (
      select 1 from public.medico_entradas e join public.medico_outbox o
        on o.id=e.referencia_outbox and o.user_id=e.user_id
      where e.user_id=p_user_id and e.tratado_em is null and o.demonstrativo_id=v_nota_id
        and o.acao in ('envio_nota','cobranca_pagamento','cobranca_divergencia')
    )
    or (v_fila.acao='cobranca_pagamento' and (
      (v_conferencia->>'vencimento')::date is distinct from v_nota.vencimento_em
      or v_nota.vencimento_em >= (statement_timestamp() at time zone 'America/Sao_Paulo')::date
      or not exists (select 1 from public.medico_nota_evidencias e where e.user_id=p_user_id and e.demonstrativo_id=v_nota_id)
      or not exists (select 1 from public.medico_outbox o where o.user_id=p_user_id and o.demonstrativo_id=v_nota_id
        and o.acao='envio_nota' and o.status='enviado'
        and (o.enviado_em at time zone 'America/Sao_Paulo')::date=v_nota.nota_enviada_em)
    ))
    or (v_fila.acao='cobranca_divergencia' and (
      (statement_timestamp() at time zone 'America/Sao_Paulo')::date < v_nota.recebido_em + v_hospital.cobrar_tolerancia
      or exists (select 1 from public.medico_demonstrativos outra where outra.user_id=p_user_id and outra.id<>v_nota_id
        and outra.hospital_id=v_nota.hospital_id and outra.referencia=v_nota.referencia and not outra.exemplo
        and outra.created_at > (v_conferencia->>'confirmado_em')::timestamptz)
    ))
    or nullif(p_destinatario,'') is null or p_destinatario is distinct from lower(trim(coalesce(
        nullif(v_hospital.email_cobrancas,''), v_hospital.email_financeiro)))
    or not exists (select 1 from public.medico_automacao_config
      where user_id = p_user_id and estado = 'ativa')
    or (v_fila.acao = 'cobranca_pagamento' and (
      v_saldo is null or p_saldo_centavos is null or round(v_saldo * 100) <> p_saldo_centavos))
  then
    update public.medico_outbox set status = case when v_cancelar then 'cancelado' else 'pendente' end,
      iniciado_em = null, reserva_token = null, tentativas = greatest(tentativas - 1, 0), proxima_em = now()
      where id = p_id and user_id = p_user_id;
    return false;
  end if;

  update public.medico_outbox set despacho_em = clock_timestamp(), destinatario = p_destinatario
    where id = p_id and user_id = p_user_id;
  return true;
end;
$$;

create or replace function public.autorizar_cobranca_agenda_medica(
  p_user_id uuid, p_id uuid, p_reserva uuid, p_destinatario text, p_cirurgias uuid[]
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  v_outbox public.medico_outbox%rowtype;
  v_total integer;
  v_hospital public.medico_hospitais%rowtype;
  v_hoje date := (statement_timestamp() at time zone 'America/Sao_Paulo')::date;
  v_suspensas uuid[];
begin
  if coalesce(cardinality(p_cirurgias),0) = 0 then return false; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text,0));
  select * into v_outbox from public.medico_outbox
    where id = p_id and user_id = p_user_id and reserva_token = p_reserva
      and acao = 'cobranca_demonstrativo' and status = 'processando'
      and destinatario is null for update;
  if not found then return false; end if;
  select * into v_hospital from public.medico_hospitais where user_id=p_user_id
    and id=v_outbox.hospital_id and not exemplo for share;
  if not found or p_destinatario is distinct from lower(trim(coalesce(nullif(v_hospital.email_cobrancas,''),
      nullif(v_hospital.email_financeiro,''), case when v_outbox.cobranca_manual then v_hospital.email end)))
    then return false; end if;
  if not v_outbox.cobranca_manual and (
    not v_hospital.cobrar_auto or length(trim(v_hospital.prazo_demonstrativo_fonte)) < 3
    or v_outbox.rodada > v_hospital.cobrar_limite
    or not exists (select 1 from public.medico_automacao_config where user_id=p_user_id and estado='ativa')
    or exists (select 1 from public.medico_entradas e join public.medico_outbox o
      on o.user_id=e.user_id and o.id=e.referencia_outbox
      where e.user_id=p_user_id and e.tratado_em is null and o.acao='cobranca_demonstrativo'
        and o.hospital_id=v_outbox.hospital_id and o.referencia=v_outbox.referencia)
    or exists (select 1 from public.medico_entradas e where e.user_id=p_user_id and e.tratado_em is null
      and e.canal='email' and e.autenticacao_consultada
      and (e.remetente_verificado=any(v_hospital.emails_demonstrativos)
        or e.remetente_verificado=lower(trim(v_hospital.email))
        or e.remetente_verificado=lower(trim(v_hospital.email_financeiro))
        or e.remetente_verificado=lower(trim(v_hospital.email_cobrancas)))
      and coalesce(e.leitura->>'tipo','desconhecido') in ('autorizacao','complementar','desconhecido'))
  ) then return false; end if;
  select array_agg(s.cirurgia_id) into v_suspensas
    from public.cirurgias_com_demonstrativo_em_conferencia(p_user_id,array(
      select c.id from public.medico_cirurgias c
      where c.user_id = p_user_id and c.hospital_id = v_outbox.hospital_id
        and to_char(c.data,'YYYY-MM') = v_outbox.referencia and not c.exemplo
        and not c.confirmar and c.cancelada_em is null and c.demonstrativo_id is null
    )) s;
  if coalesce(v_suspensas && p_cirurgias,false) then
    update public.medico_outbox set suspensa_em = clock_timestamp(), retomada_em = null where id = p_id and user_id = p_user_id;
    return false;
  end if;
  select count(*) into v_total from (
    select c.id from public.medico_cirurgias c
      where c.id = any(p_cirurgias) and c.user_id = p_user_id and c.hospital_id = v_outbox.hospital_id
      and to_char(c.data,'YYYY-MM') = v_outbox.referencia and not c.exemplo
      and c.data <= (statement_timestamp() at time zone 'America/Sao_Paulo')::date
      and not c.confirmar and c.cancelada_em is null and c.demonstrativo_id is null
      and (v_outbox.cobranca_manual or (
        (nullif(trim(c.competencia),'') is null or c.competencia=to_char(c.data,'MM/YYYY') or c.competencia=v_outbox.referencia)
        and v_hoje >= (date_trunc('month',c.data)::date + make_interval(months=>v_hospital.demonstrativo_meses))::date
          + (v_hospital.demonstrativo_dia - 1) + v_hospital.cobrar_tolerancia
      ))
      order by c.id for update
  ) elegiveis;
  if v_total <> cardinality(p_cirurgias) then return false; end if;
  update public.medico_outbox set destinatario = p_destinatario, cirurgias_cobranca = p_cirurgias,
    suspensa_em = case when v_suspensas is not null then coalesce(suspensa_em,clock_timestamp()) else suspensa_em end,
    retomada_em = case when suspensa_em is not null and v_suspensas is null then clock_timestamp() end
    where id = p_id and user_id = p_user_id;
  if v_suspensas is null then
    update public.medico_outbox set retomada_em = clock_timestamp()
      where user_id = p_user_id and id <> p_id and hospital_id = v_outbox.hospital_id and referencia = v_outbox.referencia
        and acao = 'cobranca_demonstrativo' and suspensa_em is not null and retomada_em is null;
  end if;
  return true;
end;
$$;
