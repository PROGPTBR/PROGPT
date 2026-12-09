\set ON_ERROR_STOP on
begin read only;
select exists (
  select 1 from auth.users u join public.profiles p on p.id = u.id
  join public.medico_config c on c.user_id = u.id
  join public.medico_automacao_config a on a.user_id = u.id
  where u.id = :'piloto'::uuid and p.area_medica = 'medico' and u.deleted_at is null
    and coalesce(u.banned_until, '-infinity') < now()
    and (not :'exigir_documentos'::boolean or c.documentos_auto) and a.estado = 'ativa'
) as piloto_apto
\gset
\if :piloto_apto
\else
  do $$ begin raise exception 'Piloto sem acesso médico, opt-in ou agenda ativa. Confira o cadastro e a autorização.'; end $$;
\endif
select count(*) filter (where processar_em is not null) as entradas_agendadas,
       count(*) filter (where not autenticacao_consultada) as entradas_sem_autenticacao,
       count(*) as entradas_abertas
  from public.medico_entradas
  where user_id = :'piloto'::uuid and canal = 'email' and tratado_em is null;
rollback;
