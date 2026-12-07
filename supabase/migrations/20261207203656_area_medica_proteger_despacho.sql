alter table public.medico_outbox
  add column despacho_em timestamptz,
  add column reserva_token uuid;

-- A nota e a fila são sempre bloqueadas nessa ordem. O transporte externo
-- começa depois do commit, sem manter locks durante o envio.
create function public.autorizar_despacho_cobranca_medica(
  p_user_id uuid, p_id uuid, p_reserva uuid, p_destinatario text, p_saldo_centavos bigint
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  v_nota_id uuid;
  v_nota public.medico_demonstrativos%rowtype;
  v_fila public.medico_outbox%rowtype;
  v_hospital public.medico_hospitais%rowtype;
  v_saldo numeric;
  v_cancelar boolean;
begin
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
    where id = v_nota.hospital_id and user_id = p_user_id;
  v_cancelar := v_nota.contestacao_aberta or (v_nota.pago_em is not null and v_nota.valor_pago is null)
    or coalesce(v_nota.nota_liquido, v_nota.valor_total) <= v_nota.recebido_alocado + coalesce(v_nota.valor_pago,0);
  if v_fila.acao = 'cobranca_pagamento' then
    v_saldo := public.saldo_cobravel_medico(p_user_id, v_nota_id);
  end if;

  if v_cancelar or v_nota.exemplo or v_nota.tipo <> 'hospital' or v_hospital.id is null
    or v_hospital.exemplo or not v_hospital.cobrar_auto or v_fila.rodada > v_hospital.cobrar_limite
    or nullif(p_destinatario,'') is null or p_destinatario is distinct from lower(trim(coalesce(
        nullif(v_hospital.email_cobrancas,''), nullif(v_hospital.email_financeiro,''), v_hospital.email)))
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

create function public.reagendar_cobranca_medica(
  p_user_id uuid, p_id uuid, p_reserva uuid, p_proxima timestamptz, p_contar_tentativa boolean
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  v_nota_id uuid;
  v_nota public.medico_demonstrativos%rowtype;
begin
  select demonstrativo_id into v_nota_id from public.medico_outbox
    where id = p_id and user_id = p_user_id and acao in ('cobranca_pagamento','cobranca_divergencia');
  if not found then return false; end if;
  select * into v_nota from public.medico_demonstrativos
    where id = v_nota_id and user_id = p_user_id for no key update;
  if not found then return false; end if;

  update public.medico_outbox
    set status = case when v_nota.contestacao_aberta or (v_nota.pago_em is not null and v_nota.valor_pago is null)
      or coalesce(v_nota.nota_liquido, v_nota.valor_total) <= v_nota.recebido_alocado + coalesce(v_nota.valor_pago,0)
      then 'cancelado' else 'pendente' end,
      proxima_em = p_proxima, despacho_em = null, iniciado_em = null, reserva_token = null,
      tentativas = case when p_contar_tentativa then tentativas else greatest(tentativas - 1, 0) end
    where id = p_id and user_id = p_user_id and status = 'processando'
      and reserva_token = p_reserva and despacho_em is not null;
  return found;
end;
$$;

revoke execute on function public.autorizar_despacho_cobranca_medica(uuid,uuid,uuid,text,bigint),
  public.reagendar_cobranca_medica(uuid,uuid,uuid,timestamptz,boolean) from public, anon, authenticated;
grant execute on function public.autorizar_despacho_cobranca_medica(uuid,uuid,uuid,text,bigint),
  public.reagendar_cobranca_medica(uuid,uuid,uuid,timestamptz,boolean) to service_role;

create or replace function public.cancelar_cobranca_medica_quitada() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  saldo_novo numeric := coalesce(new.nota_liquido,new.valor_total) - new.recebido_alocado - coalesce(new.valor_pago,0);
  saldo_anterior numeric := coalesce(old.nota_liquido,old.valor_total) - old.recebido_alocado - coalesce(old.valor_pago,0);
  cancelar boolean := new.contestacao_aberta or (new.pago_em is not null and new.valor_pago is null) or saldo_novo <= 0;
begin
  if cancelar or saldo_novo is distinct from saldo_anterior or old.contestacao_aberta
    or new.pago_em is distinct from old.pago_em then
    update public.medico_outbox
      set status = case when cancelar then 'cancelado' else 'pendente' end,
        iniciado_em = null, reserva_token = null, proxima_em = now(),
        tentativas = case when status = 'processando' then greatest(tentativas - 1,0) else tentativas end
      where user_id = new.user_id and demonstrativo_id = new.id
        and acao in ('cobranca_pagamento','cobranca_divergencia') and despacho_em is null
        and status in ('pendente','processando','cancelado');
  end if;
  return new;
end;
$$;

drop trigger medico_cancelar_cobranca_quitada on public.medico_demonstrativos;
create trigger medico_cancelar_cobranca_quitada
  after update of recebido_alocado, valor_pago, pago_em, nota_liquido, valor_total, contestacao_aberta
  on public.medico_demonstrativos for each row
  when (current_user = 'service_role' or current_user = 'postgres')
  execute function public.cancelar_cobranca_medica_quitada();

-- A verificação manual pode usar a mesma reserva com o agendamento desligado.
create or replace function public.reservar_automacao_medica(p_user_id uuid, p_token uuid, p_agendada boolean)
returns integer language sql security invoker set search_path = '' as $$
  update public.medico_automacao_config
    set lock_token = p_token, lock_expira_em = now() + interval '10 minutes', updated_at = now()
    where user_id = p_user_id
      and (not p_agendada or (estado = 'ativa' and proxima_execucao_em <= now()))
      and (lock_expira_em is null or lock_expira_em <= now())
    returning geracao;
$$;
