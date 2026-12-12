\set ON_ERROR_STOP on
do $$
declare
  tabela text;
  assinatura text;
begin
  foreach tabela in array array['medico_config','medico_hospitais','medico_demonstrativos','medico_outbox',
    'medico_alocacoes','medico_extratos_importados','medico_entradas','medico_documentos','medico_originais_upload',
    'medico_automacao_config','medico_automacao_execucoes','medico_automacao_atividades']
  loop
    if not exists (
      select 1 from pg_class c where c.oid = to_regclass('public.' || tabela) and c.relrowsecurity
        and has_table_privilege('service_role', c.oid, 'SELECT')
    ) then raise exception 'Tabela, RLS ou leitura service_role ausente: %', tabela; end if;
  end loop;

  if not exists (select 1 from storage.buckets where id = 'medico-documentos' and not public)
     or not exists (select 1 from storage.buckets where id = 'medico-backups' and not public) then
    raise exception 'Buckets médicos ausentes ou sem configuração privada.';
  end if;

  foreach assinatura in array array['confirmar_pedido_nota_medico(uuid,uuid,text)',
    'confirmar_envio_outbox_medico(uuid,uuid,text)', 'reservar_automacao_medica(uuid,uuid,boolean)',
    'autorizar_despacho_cobranca_medica(uuid,uuid,uuid,text,bigint)',
    'vincular_nota_fiscal_verificada(uuid,uuid,uuid,text,date,numeric,numeric,text)',
    'aplicar_documento_medico(uuid,uuid,timestamptz,jsonb,jsonb)']
  loop
    if not exists (
      select 1 from pg_proc p
      where p.oid = to_regprocedure('public.' || assinatura) and not p.prosecdef
        and 'search_path=""' = any(p.proconfig)
        and has_function_privilege('service_role', p.oid, 'EXECUTE')
        and not has_function_privilege('anon', p.oid, 'EXECUTE')
        and not has_function_privilege('authenticated', p.oid, 'EXECUTE')
    ) then raise exception 'RPC, search_path ou ACL incompatível: %', assinatura; end if;
  end loop;

  if not exists (
    select 1 from pg_index where indexrelid = to_regclass('public.medico_hospitais_cnpj_idx')
      and indrelid = 'public.medico_hospitais'::regclass and indisunique and indisvalid and indisready
  ) or not exists (
    select 1 from pg_trigger where tgrelid = 'public.medico_hospitais'::regclass
      and tgname = 'medico_hospital_unico' and tgenabled in ('O','A') and not tgisinternal
  ) then raise exception 'Proteção contra duplicação de hospitais ausente.'; end if;

  if not exists (select 1 from pg_attribute where attrelid = 'public.medico_outbox'::regclass
    and attname = 'enviado_em' and atttypid = 'timestamptz'::regtype and not attisdropped)
    or has_table_privilege('anon', 'public.medico_outbox', 'SELECT, INSERT, UPDATE, DELETE')
    or has_table_privilege('authenticated', 'public.medico_outbox', 'SELECT, INSERT, UPDATE, DELETE')
    or not has_table_privilege('service_role', 'public.medico_outbox', 'UPDATE')
    or not has_table_privilege('service_role', 'public.medico_demonstrativos', 'UPDATE') then
    raise exception 'Coluna enviado_em ou permissões das tabelas incompatíveis.';
  end if;
end $$;

with c as (
  select pg_get_constraintdef(oid) as definicao from pg_constraint
  where conrelid = 'public.medico_hospitais'::regclass and conname = 'medico_hospitais_cnpj_check'
    and contype = 'c' and convalidated
), f as (
  select md5(btrim(replace(prosrc, E'\r\n', E'\n'), E'\r\n')) as corpo from pg_proc
  where oid = 'public.confirmar_pedido_nota_medico(uuid,uuid,text)'::regprocedure
)
select coalesce((select replace(definicao,' ','') = 'CHECK(((cnpj=''''::text)OR(cnpj~''^[0-9]{14}$''::text)))' from c),false) as cnpj_pendente,
       coalesce((select replace(definicao,' ','') = 'CHECK(((cnpj=''''::text)OR((cnpjCOLLATE"C")~''^[A-Z0-9]{12}[0-9]{2}$''::text)))' from c),false) as cnpj_aplicado,
       (select corpo = '38a71e2185ba0d4b204773c05cd1c26c' from f) as envio_pendente,
       (select corpo = '3b978e278a38aa6003ccae113ab7b35c' from f) as envio_aplicado
\gset

\if :cnpj_aplicado
\elif :cnpj_pendente
\else
  do $$ begin raise exception 'Constraint de CNPJ desconhecida ou ausente. Revisão manual necessária.'; end $$;
\endif
\if :envio_aplicado
\elif :envio_pendente
\else
  do $$ begin raise exception 'Corpo da confirmação do pedido não corresponde ao anterior nem ao candidato.'; end $$;
\endif

select :'cnpj_pendente'::boolean as cnpj_pendente, :'envio_pendente'::boolean as horario_pendente,
       (select count(*) from public.medico_hospitais h where h.cnpj <> '' and h.cnpj collate "C" !~ '^[A-Z0-9]{12}[0-9]{2}$') as cnpjs_incompativeis,
       (select count(*) from public.medico_hospitais h where h.cnpj collate "C" ~ '[A-Z]') as cnpjs_alfanumericos,
       (select count(*) from public.medico_outbox o where o.acao = 'pedido_nota' and o.status = 'enviado'
          and o.enviado_em is null) as pedidos_historicos_sem_horario;

do $$
begin
  if exists (select 1 from public.medico_hospitais h
    where h.cnpj <> '' and h.cnpj collate "C" !~ '^[A-Z0-9]{12}[0-9]{2}$') then
    raise exception 'CNPJs fora do formato canônico. Nenhum registro será regravado.';
  end if;
end $$;
