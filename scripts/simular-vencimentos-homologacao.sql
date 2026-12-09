-- Execute pelo wrapper de homologação. Sem COMMIT e sem chamada ao agendador.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';
set local idle_in_transaction_session_timeout = '15s';

select set_config('hml.piloto', :'piloto', true) as configurado_piloto,
       set_config('hml.nota', :'nota', true) as configurada_nota \gset

do $$
declare
  piloto uuid := current_setting('hml.piloto')::uuid;
  nota uuid := current_setting('hml.nota')::uuid;
begin
  if not pg_try_advisory_xact_lock(hashtextextended(piloto::text, 0)) then
    raise exception 'A conta está em uso. Encerre o teste em andamento antes de simular.';
  end if;
  perform 1 from public.medico_automacao_config
    where user_id = piloto and estado = 'pausada' and lock_token is null for update nowait;
  if not found then raise exception 'Pause a automação do piloto de teste antes da simulação.'; end if;
  perform 1
    from public.medico_demonstrativos d join public.medico_hospitais h on h.id = d.hospital_id and h.user_id = d.user_id
    where d.id = nota and d.user_id = piloto and d.tipo = 'hospital' and not d.exemplo and not h.exemplo
      and h.nome like 'HML RAPIDA - %' and d.nota_enviada_em is not null
    for update of d nowait;
  if not found then raise exception 'Selecione uma nota enviada do cenário separado HML RAPIDA.'; end if;
  if exists (select 1 from public.medico_outbox where user_id = piloto and status = 'processando') then
    raise exception 'Há envios reservados. Aguarde o término antes de simular.';
  end if;
end;
$$;

select coalesce(nota_pedida_em::text, '') as original_pedido, coalesce(vencimento_em::text, '') as original_vencimento
  from public.medico_demonstrativos where id = :'nota'::uuid and user_id = :'piloto'::uuid \gset

select :'original_pedido' as pedido_original, :'original_vencimento' as vencimento_original;
update public.medico_demonstrativos d
  set vencimento_em = (now() at time zone 'America/Sao_Paulo')::date + 1
  where d.id = :'nota'::uuid and d.user_id = :'piloto'::uuid
  returning 'a vencer' as cenario, d.vencimento_em;

update public.medico_demonstrativos d
  set vencimento_em = (now() at time zone 'America/Sao_Paulo')::date - greatest(1, h.cobrar_tolerancia)
  from public.medico_hospitais h
  where d.id = :'nota'::uuid and d.user_id = :'piloto'::uuid and h.id = d.hospital_id and h.user_id = d.user_id
  returning 'vencida e fora da tolerância' as cenario, d.vencimento_em;

select public.saldo_cobravel_medico(:'piloto'::uuid, :'nota'::uuid) as saldo_com_cobertura_confirmada;

rollback;

select coalesce(d.nota_pedida_em::text, '') = :'original_pedido'
    and coalesce(d.vencimento_em::text, '') = :'original_vencimento' as valores_restaurados
  from public.medico_demonstrativos d where d.id = :'nota'::uuid and d.user_id = :'piloto'::uuid \gset
\if :valores_restaurados
  \echo Datas originais restauradas pelo rollback.
\else
  do $$ begin raise exception 'As datas divergem após o rollback. Confira alterações concorrentes.'; end $$;
\endif
