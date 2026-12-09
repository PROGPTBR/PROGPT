alter table public.medico_hospitais add column lembrete_contador_auto boolean not null default false;
alter table public.medico_outbox add column modo_envio_nota text
  check (modo_envio_nota is null or (acao = 'envio_nota' and modo_envio_nota in ('independente', 'autorizado', 'manual_imediato')));

create table public.medico_nota_evidencias (
  documento_id uuid primary key references public.medico_documentos(id) on delete cascade,
  demonstrativo_id uuid not null unique references public.medico_demonstrativos(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  modo text not null check (modo in ('independente', 'manual')),
  sha256 text not null check (sha256 ~ '^[a-f0-9]{64}$'),
  destinatario_autorizado text,
  fonte text,
  dados jsonb not null default '{}'::jsonb,
  criada_em timestamptz not null default now(),
  revalidada_em timestamptz,
  check (
    (modo = 'manual' and fonte is null)
    or (modo = 'independente' and fonte is not null and destinatario_autorizado is null)
  )
);
create index medico_nota_evidencias_usuario_idx on public.medico_nota_evidencias(user_id);
alter table public.medico_nota_evidencias enable row level security;
revoke all on public.medico_nota_evidencias from public, anon, authenticated;
grant select, insert, update, delete on public.medico_nota_evidencias to service_role;

create or replace function public.vincular_nota_fiscal_verificada(
  p_user_id uuid, p_entrada uuid, p_documento uuid, p_numero text, p_data date,
  p_total numeric, p_liquido numeric, p_chave text
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  v_nota uuid;
begin
  if p_chave is null or p_chave collate "C" !~ '^[0-9]{9}[0-9A-Z]{14}[0-9]{22}[0-9A-Z]{4}[0-9]$' then return false; end if;
  if not public.confirmar_nota_recebida_medica(p_user_id,p_entrada,p_documento,p_numero,p_data,p_total,p_liquido)
    then return false; end if;
  select demonstrativo_id into strict v_nota from public.medico_documentos where id = p_documento and user_id = p_user_id;
  update public.medico_demonstrativos set chave_fiscal = p_chave where id = v_nota and user_id = p_user_id;
  return true;
end;
$$;

-- Aprovação, vínculo e identidade do artefato ficam na mesma transação.
create function public.vincular_evidencia_nota_medica(
  p_user_id uuid, p_entrada uuid, p_documento uuid, p_numero text, p_data date,
  p_total numeric, p_liquido numeric, p_sha256 text, p_destinatario text,
  p_fonte text, p_fiscal jsonb
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  v_nota uuid;
  v_destinatario text;
  v_dados jsonb;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 0));
  if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then return false; end if;
  -- A evidência aponta ao mesmo original privado que a entrada importou.
  if not exists (
    select 1 from public.medico_documentos
    where user_id = p_user_id and id = p_documento and caminho like (p_user_id::text || '/inbound/%')
  ) then return false; end if;
  if p_fiscal is null then
    if p_fonte is not null then return false; end if;
    if p_destinatario is not null then
      select lower(trim(coalesce(nullif(h.email_notas,''), nullif(h.email_financeiro,''), h.email))) into v_destinatario
      from public.medico_entradas e
      join public.medico_demonstrativos d on d.user_id = e.user_id and d.id::text = e.leitura->>'demonstrativoSugerido'
      join public.medico_hospitais h on h.id = d.hospital_id and h.user_id = d.user_id
      where e.user_id = p_user_id and e.id = p_entrada and not h.exemplo and not d.contestacao_aberta
      for share of h;
      if nullif(v_destinatario,'') is distinct from lower(trim(p_destinatario)) then return false; end if;
    end if;
    if not public.confirmar_nota_recebida_medica(p_user_id,p_entrada,p_documento,p_numero,p_data,p_total,p_liquido)
      then return false; end if;
  else
    if p_destinatario is not null or p_fonte is null or p_fonte !~ '^https://'
       or p_fiscal->>'sha256' is distinct from p_sha256
       or p_fiscal->>'situacao' is distinct from 'autorizada'
       or p_fiscal->>'ambiente' is distinct from 'producao'
       or p_fiscal->>'numero' is distinct from p_numero
       or p_fiscal->>'emitidaEm' is distinct from p_data::text
       or (p_fiscal->>'brutoCentavos')::numeric is distinct from p_total * 100
       or (p_fiscal->>'liquidoCentavos')::numeric is distinct from p_liquido * 100 then return false; end if;
    if not public.vincular_nota_fiscal_verificada(p_user_id,p_entrada,p_documento,p_numero,p_data,p_total,p_liquido,p_fiscal->>'chave')
      then return false; end if;
  end if;
  select demonstrativo_id into strict v_nota from public.medico_documentos where id = p_documento and user_id = p_user_id;
  if p_fiscal is null then
    select jsonb_build_object('hospitalId',d.hospital_id,'numero',d.nota_numero,'emitidaEm',d.nota_emitida_em,
      'bruto',d.valor_total,'liquido',d.nota_liquido) into strict v_dados
      from public.medico_demonstrativos d where d.id = v_nota and d.user_id = p_user_id;
  end if;
  insert into public.medico_nota_evidencias
    (documento_id,demonstrativo_id,user_id,modo,sha256,destinatario_autorizado,fonte,dados)
    values (p_documento,v_nota,p_user_id,case when p_fiscal is null then 'manual' else 'independente' end,
      p_sha256,lower(trim(p_destinatario)),p_fonte,coalesce(p_fiscal,v_dados));
  return true;
end;
$$;
revoke execute on function public.vincular_evidencia_nota_medica(uuid,uuid,uuid,text,date,numeric,numeric,text,text,text,jsonb)
  from public, anon, authenticated;
grant execute on function public.vincular_evidencia_nota_medica(uuid,uuid,uuid,text,date,numeric,numeric,text,text,text,jsonb)
  to service_role;
