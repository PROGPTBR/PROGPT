\set ON_ERROR_STOP on
begin read only;
select :'inicio'::timestamptz < :'fim'::timestamptz as janela_valida \gset
\if :janela_valida
\else
  do $$ begin raise exception 'Janela UTC inválida.'; end $$;
\endif

-- Não exibe payload, e-mail, assunto, nome, conteúdo ou identificador de usuário.
select asaas_event_id, event_type, created_at, processed_at, error is not null as tem_erro
  from public.billing_webhook_events
  where created_at >= :'inicio'::timestamptz and created_at < :'fim'::timestamptz
  order by created_at, asaas_event_id;
select count(*) as asaas_pendentes_desde_inicio
  from public.billing_webhook_events
  where created_at >= :'inicio'::timestamptz and processed_at is null;

select 'medico' as fluxo, origem_id as resend_email_id, count(*) as registros
  from public.medico_entradas where canal = 'email'
    and recebido_em >= :'inicio'::timestamptz and recebido_em < :'fim'::timestamptz group by origem_id
union all
select 'comprador', inbound_email_id, count(*) from public.comprador_quotes
  where inbound_email_id is not null and created_at >= :'inicio'::timestamptz and created_at < :'fim'::timestamptz group by inbound_email_id
union all
select 'proc2pay', context->>'inbound_email_id', count(*) from public.proc2pay_processes
  where context->>'inbound_email_id' is not null and created_at >= :'inicio'::timestamptz and created_at < :'fim'::timestamptz
  group by context->>'inbound_email_id'
order by 1, 2;
rollback;
