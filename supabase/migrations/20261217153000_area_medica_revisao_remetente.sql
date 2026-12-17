alter table public.medico_entradas
  add column revisao_remetente jsonb;

create function public.revisar_remetente_demonstrativo_medico(
  p_user_id uuid, p_entrada_id uuid, p_hospital_id uuid, p_remetente text, p_acao text
) returns boolean
language plpgsql security invoker set search_path = ''
as $$
declare
  entrada public.medico_entradas%rowtype;
  hospital public.medico_hospitais%rowtype;
  nome_hospital text;
  remetente text;
  autorizado boolean;
  evento jsonb;
begin
  if p_acao is null or p_acao not in ('autorizar', 'reprocessar') then return false; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 0));
  select * into entrada from public.medico_entradas
    where id = p_entrada_id and user_id = p_user_id and canal = 'email' for update;
  if not found or not entrada.autenticacao_consultada
    or entrada.remetente_verificado is null
    or entrada.leitura->>'tipo' is null or entrada.leitura->>'tipo' not in ('autorizacao', 'complementar')
    or entrada.leitura->>'motivo' is distinct from 'O remetente autenticado não está autorizado para este hospital ou médico.'
    or coalesce(entrada.leitura->>'duplicado', 'false') <> 'false'
    or entrada.leitura->>'demonstrativo_aplicado' is not null
    or entrada.processar_em is not null and entrada.processar_em > clock_timestamp()
    or exists (select 1 from public.medico_demonstrativos d
      where d.user_id = p_user_id and d.entrada_origem_id = p_entrada_id)
  then return false; end if;

  remetente := lower(trim(entrada.remetente_verificado));
  if remetente is distinct from p_remetente or length(remetente) > 254
    or remetente !~ '^[^[:space:]@<>]+@[^[:space:]@<>]+\.[^[:space:]@<>]+$'
    or not exists (select 1 from pg_catalog.jsonb_array_elements(coalesce(entrada.anexos_guardados, '[]')) anexo
      join public.medico_documentos d on d.id::text = anexo->>'id' and d.user_id = p_user_id
      where anexo->>'tipo' in ('autorizacao', 'complementar') and d.caminho like p_user_id::text || '/inbound/%')
  then return false; end if;

  select * into hospital from public.medico_hospitais
    where id = p_hospital_id and user_id = p_user_id and not exemplo for update;
  if not found then return false; end if;
  nome_hospital := lower(regexp_replace(trim(hospital.nome), '\s+', ' ', 'g'));
  if nome_hospital = '' or pg_catalog.jsonb_typeof(entrada.leitura->'linhas') is distinct from 'array'
    or (select count(*) from public.medico_hospitais h where h.user_id = p_user_id and not h.exemplo
      and lower(regexp_replace(trim(h.nome), '\s+', ' ', 'g')) = nome_hospital) <> 1
  then return false; end if;
  if pg_catalog.jsonb_array_length(entrada.leitura->'linhas') = 0
    or exists (select 1 from pg_catalog.jsonb_array_elements(entrada.leitura->'linhas') linha
      where lower(regexp_replace(trim(linha->>'hospital'), '\s+', ' ', 'g')) is distinct from nome_hospital
        or (linha->>'hospital_id' is not null and linha->>'hospital_id' <> p_hospital_id::text))
  then return false; end if;

  autorizado := remetente = any(hospital.emails_demonstrativos);
  if p_acao = 'autorizar' then
    if autorizado then return true; end if;
    if cardinality(hospital.emails_demonstrativos) >= 10 then return false; end if;
    update public.medico_hospitais set emails_demonstrativos = array_append(emails_demonstrativos, remetente)
      where id = p_hospital_id and user_id = p_user_id;
  else
    if not autorizado then return false; end if;
    if entrada.tratado_em is null and entrada.revisao_remetente->-1->>'acao' = 'reprocessar' then return true; end if;
  end if;

  evento := pg_catalog.jsonb_build_object('acao', p_acao, 'em', clock_timestamp(), 'usuario_id', p_user_id,
    'hospital_id', p_hospital_id, 'remetente', remetente, 'tratado_em_anterior', entrada.tratado_em);
  update public.medico_entradas set
    revisao_remetente = coalesce(revisao_remetente, '[]') || pg_catalog.jsonb_build_array(evento),
    tratado_em = case when p_acao = 'reprocessar' then null else tratado_em end
    where id = p_entrada_id and user_id = p_user_id;
  return true;
end;
$$;

revoke all on function public.revisar_remetente_demonstrativo_medico(uuid, uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.revisar_remetente_demonstrativo_medico(uuid, uuid, uuid, text, text) to service_role;
