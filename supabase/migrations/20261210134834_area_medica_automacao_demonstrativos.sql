-- Autorizações recebidas, proveniência das importações e bloqueio fiscal durante a conferência.
alter table public.medico_demonstrativos
  add column entrada_origem_id uuid references public.medico_entradas(id) on delete set null,
  add column conferencia_documental boolean not null default false;
create unique index medico_demonstrativo_entrada_origem_uidx
  on public.medico_demonstrativos(entrada_origem_id) where entrada_origem_id is not null;

alter table public.medico_entradas
  add column assinatura_demonstrativo text,
  add column reavaliar_demonstrativo boolean not null default false;
create index medico_entrada_assinatura_idx
  on public.medico_entradas(user_id, assinatura_demonstrativo) where assinatura_demonstrativo is not null;
create index medico_entrada_reavaliar_idx
  on public.medico_entradas(user_id, recebido_em) where reavaliar_demonstrativo and tratado_em is null;

alter table public.medico_cirurgias
  add column proveniencia_importacao jsonb not null default '[]'::jsonb,
  drop constraint medico_cirurgias_origem_check,
  add constraint medico_cirurgias_origem_check
    check (origem in ('manual', 'whatsapp', 'demonstrativo', 'upload', 'email'));

create function medico_interno.chave_linha_autorizada(p_linha jsonb) returns jsonb
language sql immutable security invoker set search_path = '' as $$
  select jsonb_build_array(
    p_linha->>'hospital_id', regexp_replace(trim(coalesce(p_linha->>'competencia','')), '^([0-9]{2})/([0-9]{4})$', '\2-\1'),
    p_linha->>'data', public.normalizar_nome_hospital(p_linha->>'paciente'),
    public.normalizar_nome_hospital(p_linha->>'procedimento'), lower(trim(coalesce(p_linha->>'registro',''))),
    (p_linha->>'autorizado')::numeric
  );
$$;

-- Processa as linhas seguras de uma única autorização mantendo o mesmo demonstrativo em
-- reprocessamentos. Um documento parcial permanece bloqueado para faturamento.
create function public.conciliar_autorizacao_recebida(
  p_user_id uuid, p_entrada_id uuid, p_lease timestamptz, p_leitura jsonb, p_linhas jsonb
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  v_entrada public.medico_entradas%rowtype;
  v_demo public.medico_demonstrativos%rowtype;
  v_linha jsonb;
  v_ord bigint;
  v_status text;
  v_hospital uuid;
  v_hospitais text[];
  v_ref text;
  v_assinatura text;
  v_duplicado boolean;
  v_remetente_autorizado boolean;
  v_candidatas uuid[];
  v_cirurgia public.medico_cirurgias%rowtype;
  v_itens jsonb := '[]';
  v_resultados jsonb := '[]';
  v_total numeric := 0;
  v_valor numeric;
  v_pendente boolean := false;
  v_motivo text;
  v_fiscal_ativo boolean;
  v_remetentes text[];
  v_revisao boolean;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 0));
  select * into v_entrada from public.medico_entradas
    where id = p_entrada_id and user_id = p_user_id and canal = 'email'
      and tratado_em is null and processar_em = p_lease and p_lease > clock_timestamp() for update;
  if not found then return false; end if;
  if not exists (select 1 from public.medico_automacao_config
    where user_id = p_user_id and estado = 'ativa' for update) then
    raise exception 'automacao_inativa' using errcode = 'P0001';
  end if;
  select encaminhadores_documentos into v_remetentes
    from public.medico_config where user_id = p_user_id and documentos_auto for update;
  if not found then raise exception 'documentos_desativados' using errcode = 'P0001'; end if;
  if not v_entrada.autenticacao_consultada or v_entrada.remetente_verificado is null then
    raise exception 'remetente_nao_autorizado' using errcode = 'P0001';
  end if;
  if coalesce(p_leitura->>'tipo','') not in ('autorizacao','complementar')
    or coalesce(jsonb_array_length(p_linhas),0) not between 1 and 300 then
    raise exception 'documento_invalido' using errcode = '22023';
  end if;

  select array_agg(distinct l->>'hospital_id') filter (where l->>'hospital_id' is not null),
         min(nullif(trim(l->>'competencia'),''))
    into v_hospitais, v_ref from jsonb_array_elements(p_linhas) l;
  if coalesce(cardinality(v_hospitais),0) <> 1 or v_ref is null or exists (
    select 1 from jsonb_array_elements(p_linhas) l where nullif(trim(l->>'competencia'),'') <> v_ref
  ) then raise exception 'hospital_ou_competencia_ambigua' using errcode = 'P0001'; end if;
  v_hospital := v_hospitais[1]::uuid;

  select v_entrada.remetente_verificado = any(v_remetentes)
    or v_entrada.remetente_verificado = any(array_append(h.emails_demonstrativos, lower(trim(h.email))))
    into v_remetente_autorizado from public.medico_hospitais h
    where h.id = v_hospital and h.user_id = p_user_id and not h.exemplo for share;
  if v_remetente_autorizado is distinct from true then
    raise exception 'remetente_nao_autorizado' using errcode = 'P0001';
  end if;
  if not exists (
    select 1 from public.medico_documentos d join public.medico_originais_upload a
      on a.documento_id = d.id and a.user_id = d.user_id
    where d.user_id = p_user_id and a.entrada_id = p_entrada_id and a.estado = 'gravado'
      and exists (select 1 from jsonb_array_elements(v_entrada.anexos_guardados) g
        where g->>'id' = d.id::text and g->>'tipo' in ('autorizacao','complementar'))
  ) then raise exception 'documento_invalido' using errcode = '22023'; end if;

  select encode(sha256(convert_to(jsonb_agg(k order by k)::text,'UTF8')),'hex') into v_assinatura
    from (select medico_interno.chave_linha_autorizada(l) k from jsonb_array_elements(p_linhas) l) chaves;
  select * into v_demo from public.medico_demonstrativos
    where user_id = p_user_id and entrada_origem_id = p_entrada_id for update;
  if v_demo.id is null then
    select exists (
      select 1 from public.medico_entradas e
      where e.user_id = p_user_id and e.id <> p_entrada_id and (e.tratado_em is not null or exists (
        select 1 from public.medico_demonstrativos d where d.user_id = p_user_id and d.entrada_origem_id = e.id
      ))
        and (e.assinatura_demonstrativo = v_assinatura or exists (
          select 1 from public.medico_originais_upload atual join public.medico_originais_upload anterior
            on anterior.user_id = atual.user_id and anterior.sha256 = atual.sha256
          where atual.user_id = p_user_id and atual.entrada_id = p_entrada_id and atual.estado = 'gravado'
            and anterior.entrada_id = e.id and anterior.estado = 'gravado'
            and (e.leitura->>'tipo' in ('autorizacao','complementar') or e.contexto->>'tipo' = 'demonstrativo')
        ))
    ) into v_duplicado;
    if v_duplicado then
      update public.medico_entradas set assinatura_demonstrativo = v_assinatura,
        leitura = p_leitura || jsonb_build_object('motivo','Demonstrativo duplicado. O documento equivalente já foi processado.','duplicado',true),
        tratado_em = clock_timestamp(), processar_em = null, reavaliar_demonstrativo = false
        where id = p_entrada_id and user_id = p_user_id;
      return true;
    end if;
  end if;

  select exists (
    select 1 from jsonb_array_elements(p_linhas) l
    cross join lateral public.candidatas_cirurgia_medica(p_user_id, v_hospital, l) c
    where c.demonstrativo_id is not null and c.demonstrativo_id is distinct from v_demo.id
      and l->>'hospital_id' = v_hospital::text
  ) into v_revisao;

  for v_linha, v_ord in select value, ordinality from jsonb_array_elements(p_linhas) with ordinality loop
    v_status := null;
    v_valor := (v_linha->>'autorizado')::numeric;
    if v_linha->>'hospital_id' is distinct from v_hospital::text
      or nullif(trim(v_linha->>'competencia'),'') is null
      or v_linha->>'data' is null or (v_linha->>'data')::date > (now() at time zone 'America/Sao_Paulo')::date
      or coalesce(lower(trim(v_linha->>'paciente')),'') in ('','null','nulo','none','undefined')
      or coalesce(lower(trim(v_linha->>'procedimento')),'') in ('','null','nulo','none','undefined')
      or v_valor is null or v_valor not between 0 and 10000000 or v_valor <> round(v_valor,2)
      or v_linha->>'pago' is not null then
      v_status := 'informacoes_insuficientes';
    elsif v_revisao then
      v_status := 'ja_conciliada';
    elsif exists (
      select 1 from jsonb_array_elements(p_linhas) with ordinality a(linha, ord)
      where a.ord <> v_ord
        and medico_interno.chave_linha_autorizada(a.linha) - 6 = medico_interno.chave_linha_autorizada(v_linha) - 6
    ) then
      v_status := 'correspondencia_ambigua';
    else
      select array(select c.id from public.candidatas_cirurgia_medica(p_user_id, v_hospital, v_linha) c
        order by c.id limit 2) into v_candidatas;
      if cardinality(v_candidatas) > 1 then
        v_status := 'correspondencia_ambigua';
      elsif cardinality(v_candidatas) = 1 then
        select * into v_cirurgia from public.medico_cirurgias where user_id = p_user_id and id = v_candidatas[1] for update;
        if v_cirurgia.confirmar or v_cirurgia.cancelada_em is not null then v_status := 'aguarda_realizacao';
        elsif v_cirurgia.data <> (v_linha->>'data')::date
          or lower(trim(v_cirurgia.paciente)) <> lower(trim(v_linha->>'paciente'))
          or lower(trim(v_cirurgia.procedimento)) <> lower(trim(v_linha->>'procedimento'))
          or exists (select 1 from jsonb_array_elements(v_itens) i where i->>'cirurgia_id' = v_cirurgia.id::text)
        then v_status := 'correspondencia_ambigua'; end if;
      elsif exists (
        select 1 from public.medico_cirurgias c where c.user_id = p_user_id and c.hospital_id = v_hospital
          and not c.exemplo and abs(c.data - (v_linha->>'data')::date) <= 2
          and (
            public.normalizar_nome_hospital(c.paciente) = public.normalizar_nome_hospital(v_linha->>'paciente')
            or public.normalizar_nome_hospital(c.paciente) like public.normalizar_nome_hospital(v_linha->>'paciente') || ' %'
            or public.normalizar_nome_hospital(v_linha->>'paciente') like public.normalizar_nome_hospital(c.paciente) || ' %'
          )
          and public.normalizar_nome_hospital(c.procedimento) = public.normalizar_nome_hospital(v_linha->>'procedimento')
      ) then
        v_status := 'correspondencia_ambigua';
      elsif trim(coalesce(v_linha->>'registro','')) = ''
        and public.normalizar_nome_hospital(v_linha->>'paciente') !~ '^[a-z]{2,}( [a-z0-9]+)* [a-z]{2,}$' then
        v_status := 'informacoes_insuficientes';
      else
        insert into public.medico_cirurgias
          (user_id, hospital_id, competencia, data, paciente, procedimento, registro, convenio, origem, proveniencia_importacao)
        values (p_user_id, v_hospital, v_ref, (v_linha->>'data')::date, v_linha->>'paciente', v_linha->>'procedimento',
          coalesce(v_linha->>'registro',''), coalesce(v_linha->>'convenio',''), 'demonstrativo',
          jsonb_build_array(jsonb_build_object('entrada_id',p_entrada_id,'linha',v_ord,'origem','demonstrativo')))
        returning * into v_cirurgia;
      end if;
    end if;
    if v_status is null then
      v_itens := v_itens || jsonb_build_array(jsonb_build_object(
        'cirurgia_id',v_cirurgia.id,'linha_origem',v_ord,'data',v_linha->>'data','paciente',v_linha->>'paciente',
        'procedimento',v_linha->>'procedimento','registro',coalesce(v_linha->>'registro',''),
        'convenio',coalesce(v_linha->>'convenio',''),'valor',v_valor));
      v_total := v_total + v_valor;
      v_status := case when v_cirurgia.valor is not null and v_cirurgia.valor <> v_valor
        then 'divergencia_de_valores' else 'conciliada' end;
    else v_pendente := true;
    end if;
    v_resultados := v_resultados || jsonb_build_array(jsonb_build_object('linha',v_ord,'situacao',v_status));
  end loop;

  if jsonb_array_length(v_itens) > 0 then
    if v_demo.id is null then
      insert into public.medico_demonstrativos(user_id,hospital_id,referencia,recebido_em,valor_total,itens,entrada_origem_id,conferencia_documental)
      values (p_user_id,v_hospital,v_ref,(v_entrada.recebido_em at time zone 'America/Sao_Paulo')::date,
        v_total,v_itens,p_entrada_id,v_pendente) returning * into v_demo;
    else
      v_fiscal_ativo := v_demo.nota_pedida_em is not null or v_demo.nota_emitida_em is not null
        or v_demo.nota_enviada_em is not null or v_demo.pago_em is not null or v_demo.recebido_alocado > 0;
      if v_fiscal_ativo or exists (
        select 1 from jsonb_array_elements(v_demo.itens) anterior
        where not v_itens @> jsonb_build_array(anterior)
      ) then raise exception 'demonstrativo_revisao_financeira' using errcode = 'P0001'; end if;
      update public.medico_demonstrativos set itens = v_itens, valor_total = v_total, conferencia_documental = v_pendente
        where id = v_demo.id and user_id = p_user_id;
    end if;
    update public.medico_cirurgias c set demonstrativo_id = v_demo.id
      where c.user_id = p_user_id and c.demonstrativo_id is null and c.id in (
        select (i->>'cirurgia_id')::uuid from jsonb_array_elements(v_itens) i
      );
    update public.medico_documentos d set demonstrativo_id = v_demo.id, tipo = 'demonstrativo'
      where d.user_id = p_user_id and d.id::text in (
        select a->>'id' from jsonb_array_elements(v_entrada.anexos_guardados) a where a->>'tipo' in ('autorizacao','complementar')
      );
  end if;
  v_motivo := case when v_revisao then 'Há procedimentos já conciliados. Confira se esta é uma revisão do demonstrativo.'
    when v_pendente then 'Há procedimentos pendentes de conferência. O faturamento permanece suspenso.'
    else null end;
  update public.medico_entradas set assinatura_demonstrativo = v_assinatura,
    leitura = p_leitura || jsonb_build_object('motivo',v_motivo,'processamento_linhas',v_resultados,'demonstrativo_aplicado',v_demo.id),
    processar_em = null, tratado_em = case when not v_pendente then clock_timestamp() end,
    reavaliar_demonstrativo = v_pendente and not v_revisao
    where user_id = p_user_id and id = p_entrada_id;
  return true;
end;
$$;

grant usage on schema medico_interno to service_role;
revoke execute on function medico_interno.chave_linha_autorizada(jsonb) from public, anon, authenticated;
grant execute on function medico_interno.chave_linha_autorizada(jsonb) to service_role;
revoke execute on function public.conciliar_autorizacao_recebida(uuid,uuid,timestamptz,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.conciliar_autorizacao_recebida(uuid,uuid,timestamptz,jsonb,jsonb) to service_role;

-- Publica a leitura autenticada no mesmo ponto de serialização que o despacho.
create function public.registrar_leitura_autorizacao_medica(
  p_user_id uuid, p_entrada_id uuid, p_lease timestamptz, p_leitura jsonb, p_anexos jsonb
) returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text,0));
  update public.medico_entradas set leitura = p_leitura, anexos_guardados = p_anexos
    where user_id = p_user_id and id = p_entrada_id and processar_em = p_lease
      and tratado_em is null and canal = 'email' and p_lease > clock_timestamp();
  return found;
end;
$$;
revoke execute on function public.registrar_leitura_autorizacao_medica(uuid,uuid,timestamptz,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.registrar_leitura_autorizacao_medica(uuid,uuid,timestamptz,jsonb,jsonb) to service_role;

-- A planilha apenas completa lacunas na cirurgia oriunda do demonstrativo.
create function medico_interno.complementar_cirurgia_importada(
  p_user_id uuid, p_cirurgia_id uuid, p_entrada_id uuid, p_linha jsonb
) returns void language plpgsql security invoker set search_path = '' as $$
declare
  v_c public.medico_cirurgias%rowtype;
  v_nova public.medico_cirurgias%rowtype;
  v_informados jsonb;
  v_lacunas jsonb;
  v_campos text[];
begin
  select * into v_c from public.medico_cirurgias where user_id = p_user_id and id = p_cirurgia_id
    and origem = 'demonstrativo' and not exemplo for update;
  if not found then return; end if;
  select coalesce(jsonb_object_agg(k,trim(v)),'{}') into v_informados
    from jsonb_each_text(p_linha || jsonb_build_object('valor',p_linha->'previsto')) f(k,v)
    where k in ('valor','registro','convenio','competencia','hora','funcao','atendimento','carteirinha','senha','tuss','observacao')
      and nullif(trim(v),'') is not null;
  if (v_informados->>'hora' is not null and v_informados->>'hora' !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
    or exists (
      select 1 from jsonb_each_text(v_informados) f(k,v)
        where nullif(trim(to_jsonb(v_c)->>k),'') is not null and k not in ('competencia','observacao')
          and case when k = 'valor' then (v::numeric is distinct from v_c.valor)
            else lower(trim(to_jsonb(v_c)->>k)) <> lower(v) end
    ) then raise exception 'conflito_importacao_cirurgia' using errcode = 'P0001'; end if;
  select jsonb_object_agg(k,v),array_agg(k order by k) into v_lacunas,v_campos
    from jsonb_each_text(v_informados) f(k,v) where nullif(trim(to_jsonb(v_c)->>k),'') is null;
  if v_campos is null then return; end if;
  v_nova := jsonb_populate_record(v_c,v_lacunas);
  perform set_config('medico.agenda_operacao',p_cirurgia_id::text,true);
  update public.medico_cirurgias set
    valor = v_nova.valor, registro = v_nova.registro, convenio = v_nova.convenio,
    competencia = v_nova.competencia, hora = v_nova.hora, funcao = v_nova.funcao,
    atendimento = v_nova.atendimento, carteirinha = v_nova.carteirinha, senha = v_nova.senha,
    tuss = v_nova.tuss, observacao = v_nova.observacao,
    proveniencia_importacao = v_c.proveniencia_importacao ||
      jsonb_build_array(jsonb_build_object('entrada_id',p_entrada_id,'origem','upload','campos',v_campos))
    where user_id = p_user_id and id = p_cirurgia_id;
  perform set_config('medico.agenda_operacao','',true);
end;
$$;
revoke execute on function medico_interno.complementar_cirurgia_importada(uuid,uuid,uuid,jsonb) from public, anon, authenticated;
grant execute on function medico_interno.complementar_cirurgia_importada(uuid,uuid,uuid,jsonb) to service_role;

-- Reutiliza o demonstrativo já salvo e altera somente o vínculo. Registros com
-- correspondências múltiplas ou envio em curso permanecem para conferência.
create function medico_interno.reconciliar_cirurgia_nova() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  v_alvos jsonb;
  v_id uuid;
  v_indice text;
  v_hospital text;
begin
  if new.exemplo or new.origem = 'demonstrativo' or new.confirmar or new.cancelada_em is not null
    or new.demonstrativo_id is not null or new.data > (now() at time zone 'America/Sao_Paulo')::date then return new; end if;
  if tg_op = 'UPDATE' and new.confirmar is not distinct from old.confirmar
    and new.hospital_id is not distinct from old.hospital_id and new.data is not distinct from old.data
    and new.paciente is not distinct from old.paciente and new.procedimento is not distinct from old.procedimento
    and new.registro is not distinct from old.registro then return new; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(new.user_id::text, 0));

  select nome into v_hospital from public.medico_hospitais where user_id = new.user_id and id = new.hospital_id;
  update public.medico_entradas e set processar_em = clock_timestamp(), tentativas = 0
    where e.user_id = new.user_id and e.canal = 'email' and e.tratado_em is null and e.processar_em is null
      and not coalesce((e.leitura->>'duplicado')::boolean,false)
      and (e.reavaliar_demonstrativo or e.assinatura_demonstrativo is null)
      and e.leitura->>'tipo' in ('autorizacao','complementar')
      and exists (select 1 from jsonb_array_elements(e.leitura->'linhas') i
        where (i->>'hospital_id' = new.hospital_id::text or
          public.normalizar_nome_hospital(i->>'hospital') = public.normalizar_nome_hospital(v_hospital))
          and i->>'data' = new.data::text
          and lower(trim(i->>'paciente')) = lower(trim(new.paciente))
          and lower(trim(i->>'procedimento')) = lower(trim(new.procedimento))
          and (trim(new.registro) = '' or trim(coalesce(i->>'registro','')) = '' or lower(trim(new.registro)) = lower(trim(i->>'registro'))));

  select jsonb_agg(jsonb_build_array(x.id,x.indice)) into v_alvos from (
    select d.id, a.ord - 1 as indice
    from public.medico_demonstrativos d cross join lateral jsonb_array_elements(d.itens) with ordinality a(i,ord)
    where d.user_id = new.user_id and d.hospital_id = new.hospital_id and not d.exemplo and d.tipo = 'hospital'
      and not d.conferencia_documental and a.i->>'cirurgia_id' is null
      and a.i->>'data' = new.data::text
      and lower(trim(a.i->>'paciente')) = lower(trim(new.paciente))
      and lower(trim(a.i->>'procedimento')) = lower(trim(new.procedimento))
      and (select array_agg(c.id) from public.candidatas_cirurgia_medica(new.user_id,new.hospital_id,a.i) c) = array[new.id]
    limit 2
  ) x;
  if coalesce(jsonb_array_length(v_alvos),0) <> 1 then return new; end if;
  v_id := (v_alvos->0->>0)::uuid;
  v_indice := v_alvos->0->>1;
  if exists (
    select 1 from public.medico_outbox o where o.user_id = new.user_id and o.hospital_id = new.hospital_id
      and o.referencia = to_char(new.data,'YYYY-MM') and o.acao = 'cobranca_demonstrativo'
      and o.status = 'processando' and o.destinatario is not null
  ) then return new; end if;
  update public.medico_demonstrativos set itens = jsonb_set(itens,array[v_indice,'cirurgia_id'],to_jsonb(new.id))
    where id = v_id and user_id = new.user_id;
  update public.medico_cirurgias set demonstrativo_id = v_id where id = new.id and user_id = new.user_id;
  return new;
end;
$$;
revoke execute on function medico_interno.reconciliar_cirurgia_nova() from public, anon, authenticated;
grant execute on function medico_interno.reconciliar_cirurgia_nova() to service_role;
create trigger medico_reconciliar_cirurgia_nova
  after insert or update of confirmar, hospital_id, data, paciente, procedimento, registro on public.medico_cirurgias
  for each row execute function medico_interno.reconciliar_cirurgia_nova();

create function medico_interno.proteger_faturamento_demonstrativo_parcial() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if old.conferencia_documental and
    (new.nota_pedida_em,new.nota_numero,new.nota_emitida_em,new.nota_enviada_em,new.nota_liquido,new.chave_fiscal,
     new.vencimento_em,new.pago_em,new.valor_pago,new.recebido_alocado,new.ultimo_credito_em)
    is distinct from
    (old.nota_pedida_em,old.nota_numero,old.nota_emitida_em,old.nota_enviada_em,old.nota_liquido,old.chave_fiscal,
     old.vencimento_em,old.pago_em,old.valor_pago,old.recebido_alocado,old.ultimo_credito_em)
  then raise exception 'demonstrativo_em_conferencia' using errcode = 'P0001'; end if;
  return new;
end;
$$;
revoke execute on function medico_interno.proteger_faturamento_demonstrativo_parcial() from public, anon, authenticated;
grant execute on function medico_interno.proteger_faturamento_demonstrativo_parcial() to service_role;
create trigger medico_proteger_faturamento_parcial before update on public.medico_demonstrativos
  for each row execute function medico_interno.proteger_faturamento_demonstrativo_parcial();

create function medico_interno.proteger_entrada_demonstrativo_parcial() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if old.tratado_em is null and new.tratado_em is not null and exists (
    select 1 from public.medico_demonstrativos d where d.user_id = old.user_id
      and d.entrada_origem_id = old.id and d.conferencia_documental
  ) then raise exception 'demonstrativo_em_conferencia' using errcode = 'P0001'; end if;
  return new;
end;
$$;
revoke execute on function medico_interno.proteger_entrada_demonstrativo_parcial() from public, anon, authenticated;
grant execute on function medico_interno.proteger_entrada_demonstrativo_parcial() to service_role;
create trigger medico_proteger_entrada_demonstrativo_parcial before update of tratado_em on public.medico_entradas
  for each row execute function medico_interno.proteger_entrada_demonstrativo_parcial();

-- Manual e agendado reservam a mesma rodada e usam a mesma validação final.
alter table public.medico_outbox
  add column cirurgias_cobranca uuid[],
  add column cobranca_manual boolean not null default false,
  add column suspensa_em timestamptz,
  add column retomada_em timestamptz;

create function public.cirurgias_com_demonstrativo_em_conferencia(p_user_id uuid, p_cirurgias uuid[])
returns table(cirurgia_id uuid) language sql stable security invoker set search_path = '' as $$
  select distinct c.id from public.medico_cirurgias c
  join public.medico_hospitais h on h.id = c.hospital_id and h.user_id = c.user_id
  join public.medico_entradas e on e.user_id = c.user_id and e.tratado_em is null
  cross join lateral jsonb_array_elements(e.leitura->'linhas') i
  where c.user_id = p_user_id and c.id = any(p_cirurgias) and c.demonstrativo_id is null
    and e.canal = 'email' and e.autenticacao_consultada and e.remetente_verificado is not null
    and e.leitura->>'tipo' in ('autorizacao','complementar')
    and not coalesce((e.leitura->>'duplicado')::boolean,false)
    and (e.remetente_verificado = any(array_append(h.emails_demonstrativos,lower(trim(h.email))))
      or exists (select 1 from public.medico_config cfg where cfg.user_id = p_user_id
        and e.remetente_verificado = any(cfg.encaminhadores_documentos)))
    and (i->>'hospital_id' = c.hospital_id::text or (i->>'hospital_id' is null
      and public.normalizar_nome_hospital(i->>'hospital') = public.normalizar_nome_hospital(h.nome)))
    and i->>'data' = c.data::text
    and public.normalizar_nome_hospital(i->>'paciente') = public.normalizar_nome_hospital(c.paciente)
    and public.normalizar_nome_hospital(i->>'procedimento') = public.normalizar_nome_hospital(c.procedimento)
    and (trim(c.registro) = '' or trim(coalesce(i->>'registro','')) = ''
      or lower(trim(c.registro)) = lower(trim(i->>'registro')));
$$;
revoke execute on function public.cirurgias_com_demonstrativo_em_conferencia(uuid,uuid[]) from public, anon, authenticated;
grant execute on function public.cirurgias_com_demonstrativo_em_conferencia(uuid,uuid[]) to service_role;

create or replace function public.autorizar_cobranca_agenda_medica(
  p_user_id uuid, p_id uuid, p_reserva uuid, p_destinatario text, p_cirurgias uuid[]
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  v_outbox public.medico_outbox%rowtype;
  v_total integer;
  v_suspensas uuid[];
begin
  if coalesce(cardinality(p_cirurgias),0) = 0 then return false; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text,0));
  select * into v_outbox from public.medico_outbox
    where id = p_id and user_id = p_user_id and reserva_token = p_reserva
      and acao = 'cobranca_demonstrativo' and status = 'processando'
      and destinatario is null for update;
  if not found then return false; end if;
  if not exists (
    select 1 from public.medico_hospitais h where h.user_id = p_user_id and h.id = v_outbox.hospital_id
      and not h.exemplo and (v_outbox.cobranca_manual or (
        h.cobrar_auto and exists (select 1 from public.medico_automacao_config a where a.user_id = p_user_id and a.estado = 'ativa')
      ))
      and lower(trim(coalesce(nullif(h.email_cobrancas,''),nullif(h.email_financeiro,''),h.email))) = p_destinatario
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

create or replace function public.confirmar_envio_outbox_medico(p_user_id uuid, p_id uuid, p_provedor_id text)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  mensagem public.medico_outbox%rowtype;
  hoje date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text,0));
  update public.medico_outbox set status = 'enviado', provedor_id = p_provedor_id, enviado_em = now()
    where id = p_id and user_id = p_user_id and status in ('processando','revisao')
      and acao <> 'pedido_nota' returning * into mensagem;
  if not found then return false; end if;
  if mensagem.acao = 'envio_nota' then
    update public.medico_demonstrativos d
      set nota_enviada_em = coalesce(d.nota_enviada_em,hoje),
          vencimento_em = coalesce(d.vencimento_em,hoje + h.prazo_pagamento_dias)
      from public.medico_hospitais h
      where d.id = mensagem.demonstrativo_id and d.user_id = p_user_id
        and h.id = d.hospital_id and h.user_id = p_user_id;
  elsif mensagem.acao = 'cobranca_demonstrativo' then
    update public.medico_cirurgias set cobrada_em = hoje
      where user_id = p_user_id and id = any(mensagem.cirurgias_cobranca)
        and demonstrativo_id is null and not confirmar and cancelada_em is null;
  end if;
  return true;
end;
$$;

create or replace function public.aplicar_documento_medico(
  p_user_id uuid, p_entrada_id uuid, p_lease timestamptz, p_leitura jsonb, p_linhas jsonb
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  v_entrada public.medico_entradas%rowtype;
  v_tipo text := p_leitura->>'tipo';
  v_linha record;
  v_ids uuid[];
  v_usadas uuid[] := '{}';
  v_itens jsonb := '[]';
  v_total numeric := 0;
  v_id uuid;
  v_hospital uuid;
  v_referencia text;
  v_encaminhadores text[];
  v_emails_hospital text[];
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 0));
  select * into v_entrada from public.medico_entradas
    where id = p_entrada_id and user_id = p_user_id and canal in ('email', 'upload')
      and tratado_em is null and processar_em = p_lease and p_lease > clock_timestamp() for update;
  if not found then return false; end if;

  -- E-mail mantém todas as barreiras homologadas. Upload direto é autorizado
  -- pela sessão no servidor e pela propriedade da entrada/hospital.
  if v_entrada.canal = 'email' then
    perform 1 from public.medico_automacao_config
      where user_id = p_user_id and estado = 'ativa' for update;
    if not found then raise exception 'automacao_inativa' using errcode = 'P0001'; end if;
    select encaminhadores_documentos into v_encaminhadores from public.medico_config
      where user_id = p_user_id and documentos_auto for update;
    if not found then raise exception 'documentos_desativados' using errcode = 'P0001'; end if;
    if v_entrada.remetente_verificado is null or not v_entrada.autenticacao_consultada then
      raise exception 'remetente_nao_autorizado' using errcode = 'P0001';
    end if;
  else
    if p_leitura is distinct from v_entrada.leitura
      or (v_entrada.contexto->>'tipo' = 'cirurgias') is distinct from (v_tipo = 'cirurgias') then
      raise exception 'documento_invalido' using errcode = '22023';
    end if;
    perform 1 from public.medico_documentos d where d.user_id = p_user_id
      and d.id::text = v_entrada.anexos_guardados->0->>'id' for share;
    if not found then raise exception 'documento_invalido' using errcode = '22023'; end if;
  end if;

  if v_tipo is null or v_tipo not in ('cirurgias', 'autorizacao', 'complementar')
    or coalesce(jsonb_array_length(p_linhas), 0) not between 1 and 300 then
    raise exception 'documento_invalido' using errcode = '22023';
  end if;

  for v_linha in select * from jsonb_to_recordset(p_linhas) as l(
    hospital_id uuid, competencia text, paciente text, data date,
    procedimento text, registro text, convenio text, previsto numeric, autorizado numeric, pago numeric,
    hora text, funcao text, atendimento text, carteirinha text, senha text, tuss text, observacao text
  ) loop
    if v_linha.data is null or v_linha.data > (now() at time zone 'America/Sao_Paulo')::date
      or nullif(trim(v_linha.paciente), '') is null
      or lower(trim(v_linha.paciente)) in ('null', 'nulo', 'undefined', 'none')
      or nullif(trim(v_linha.procedimento), '') is null
      or (v_linha.previsto is not null and (v_linha.previsto not between 0 and 10000000 or v_linha.previsto <> round(v_linha.previsto,2)))
      or (v_linha.autorizado is not null and (v_linha.autorizado not between 0 and 10000000 or v_linha.autorizado <> round(v_linha.autorizado,2)))
      or v_linha.pago is not null
      or (v_tipo = 'cirurgias' and (v_linha.previsto is null or v_linha.autorizado is not null))
      or (v_tipo <> 'cirurgias' and (v_linha.autorizado is null or nullif(trim(v_linha.competencia),'') is null)) then
      raise exception 'linha_invalida' using errcode = '22023';
    end if;
    select array_append(h.emails_demonstrativos, lower(trim(h.email))) into v_emails_hospital from public.medico_hospitais h
      where h.id = v_linha.hospital_id and h.user_id = p_user_id and not h.exemplo for share;
    if not found then raise exception 'linha_invalida' using errcode = '22023'; end if;
    if v_entrada.canal = 'upload' and v_linha.hospital_id is distinct from (v_entrada.contexto->>'hospital_id')::uuid then
      raise exception 'linha_invalida' using errcode = '22023';
    end if;
    if v_entrada.canal = 'email' and not (v_entrada.remetente_verificado = any(v_encaminhadores))
      and not (v_entrada.remetente_verificado = any(v_emails_hospital)) then
      raise exception 'remetente_nao_autorizado' using errcode = 'P0001';
    end if;
    select array(select c.id from public.medico_cirurgias c
      where c.id in (select id from public.candidatas_cirurgia_medica(p_user_id, v_linha.hospital_id, to_jsonb(v_linha)))
      order by c.id limit 2 for update of c) into v_ids;
    if cardinality(v_ids) > 1 then
      raise exception 'conferencia_necessaria' using errcode = 'P0001';
    end if;
    if v_tipo = 'cirurgias' then
      if cardinality(v_ids) = 0 then
        if v_entrada.canal = 'upload' and exists (
          select 1 from public.medico_cirurgias c where c.user_id = p_user_id and c.hospital_id = v_linha.hospital_id
            and c.origem = 'demonstrativo' and not c.exemplo and c.data = v_linha.data
            and public.normalizar_nome_hospital(c.paciente) = public.normalizar_nome_hospital(v_linha.paciente)
            and public.normalizar_nome_hospital(c.procedimento) = public.normalizar_nome_hospital(v_linha.procedimento)
        ) then raise exception 'conflito_importacao_cirurgia' using errcode = 'P0001'; end if;
        insert into public.medico_cirurgias (
          user_id, hospital_id, competencia, data, paciente, procedimento, registro, convenio, valor, origem
        ) values (
          p_user_id, v_linha.hospital_id, coalesce(v_linha.competencia,''), v_linha.data,
          v_linha.paciente, v_linha.procedimento, coalesce(v_linha.registro,''), coalesce(v_linha.convenio,''),
          v_linha.previsto, case when v_entrada.canal = 'upload' then 'upload' else 'email' end
        ) returning id into v_id;
      else
        v_id := v_ids[1];
        if v_entrada.canal = 'upload' then
          perform medico_interno.complementar_cirurgia_importada(p_user_id,v_id,p_entrada_id,to_jsonb(v_linha));
        end if;
      end if;
    else
      if cardinality(v_ids) <> 1 or v_linha.autorizado is null or v_linha.competencia = '' then
        raise exception 'conferencia_necessaria' using errcode = 'P0001';
      end if;
      v_id := v_ids[1];
      if v_hospital is null then
        v_hospital := v_linha.hospital_id;
        v_referencia := v_linha.competencia;
      end if;
      if v_hospital <> v_linha.hospital_id or v_referencia <> v_linha.competencia
        or exists (select 1 from public.medico_cirurgias c where c.id = v_id
          and c.demonstrativo_id is not null) then
        raise exception 'conferencia_necessaria' using errcode = 'P0001';
      end if;
      v_total := v_total + v_linha.autorizado;
      v_itens := v_itens || jsonb_build_array(jsonb_build_object(
        'cirurgia_id', v_id, 'data', v_linha.data, 'paciente', v_linha.paciente,
        'procedimento', v_linha.procedimento, 'registro', v_linha.registro,
        'convenio', v_linha.convenio, 'valor', v_linha.autorizado
      ));
    end if;
    if v_id = any(v_usadas) or exists (
      select 1 from public.medico_cirurgias c where c.id = v_id and (
        c.data <> v_linha.data or lower(trim(c.paciente)) <> lower(trim(v_linha.paciente))
        or lower(trim(c.procedimento)) <> lower(trim(v_linha.procedimento))
        or (v_linha.registro <> '' and c.registro <> '' and lower(trim(c.registro)) <> lower(trim(v_linha.registro)))
        or (v_tipo = 'cirurgias' and c.valor is not null and v_linha.previsto is not null and c.valor <> v_linha.previsto)
      )) then
      raise exception 'conferencia_necessaria' using errcode = 'P0001';
    end if;
    v_usadas := array_append(v_usadas, v_id);
  end loop;

  if v_tipo <> 'cirurgias' then
    insert into public.medico_demonstrativos (user_id, hospital_id, referencia, recebido_em, valor_total, itens)
    values (p_user_id, v_hospital, v_referencia, (v_entrada.recebido_em at time zone 'America/Sao_Paulo')::date, v_total, v_itens)
    returning id into v_id;
    update public.medico_cirurgias set demonstrativo_id = v_id
      where user_id = p_user_id and id = any(v_usadas);
    update public.medico_documentos set demonstrativo_id = v_id, tipo = 'demonstrativo'
      where user_id = p_user_id and id::text in (
        select a->>'id' from jsonb_array_elements(v_entrada.anexos_guardados) as a
          where a->>'tipo' in ('autorizacao', 'complementar')
      );
  else
    update public.medico_documentos set tipo = 'cirurgias'
      where user_id = p_user_id and id::text in (
        select a->>'id' from jsonb_array_elements(v_entrada.anexos_guardados) as a
      );
  end if;
  update public.medico_entradas set tratado_em = now(), processar_em = null, leitura = p_leitura
    where id = p_entrada_id and user_id = p_user_id;
  return true;
end;
$$;
