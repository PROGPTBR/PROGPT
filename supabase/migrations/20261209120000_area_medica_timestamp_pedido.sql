-- Registra o aceite no mesmo UPDATE que confirma a solicitação.
-- CREATE OR REPLACE mantém o proprietário e os privilégios existentes.
create or replace function public.confirmar_pedido_nota_medico(p_user_id uuid, p_id uuid, p_provedor_id text)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare nota uuid;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 0));
  update public.medico_outbox
    set status = 'enviado', provedor_id = p_provedor_id, enviado_em = now()
    where user_id = p_user_id and id = p_id and acao = 'pedido_nota'
      and status in ('processando', 'revisao') returning demonstrativo_id into nota;
  if not found then return false; end if;
  update public.medico_demonstrativos set nota_pedida_em =
    coalesce(nota_pedida_em, (now() at time zone 'America/Sao_Paulo')::date)
    where user_id = p_user_id and id = nota;
  return true;
end;
$$;
