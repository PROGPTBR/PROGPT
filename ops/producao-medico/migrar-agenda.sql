\set ON_ERROR_STOP on
begin;
set local lock_timeout = '3s';
set local statement_timeout = '60s';
set local idle_in_transaction_session_timeout = '60s';
select pg_advisory_xact_lock(20261209, 629618);
\ir verificar-agenda.sql
\if :agenda_pendente
  do $$ begin
    if exists (select 1 from public.medico_automacao_config where lock_expira_em > now())
      or exists (select 1 from public.medico_outbox where status = 'processando') then
      raise exception 'Ainda há reservas da automação ou do SMTP. Aguarde ou confira o histórico antes da migração.';
    end if;
  end $$;
  lock table public.medico_cirurgias in access exclusive mode;
  create temporary table preservar_cirurgias_agenda on commit drop as
    select id, origem, demonstrativo_id, cobrancas, cobrada_em, confirmar
    from public.medico_cirurgias;
  \i :agenda_sql
  do $$ begin
    if exists (
      select 1 from preservar_cirurgias_agenda a full join public.medico_cirurgias c using (id)
      where a.id is null or c.id is null
        or (a.origem, a.demonstrativo_id, a.cobrancas, a.cobrada_em) is distinct from
          (c.origem, c.demonstrativo_id, c.cobrancas, c.cobrada_em)
        or (a.origem <> 'manual' and a.confirmar is distinct from c.confirmar)
    ) then raise exception 'A migration não preservou a identidade ou os vínculos das cirurgias.'; end if;
  end $$;
\endif
\ir verificar-agenda.sql
\if :agenda_pendente
  do $$ begin raise exception 'A migration da Agenda continua pendente.'; end $$;
\endif
notify pgrst, 'reload schema';
commit;
