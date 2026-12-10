-- Edição cadastral separada da movimentação de Agenda e do fluxo financeiro.
alter table public.medico_cirurgias
  add column revisao_cadastro integer not null default 0,
  add column historico_cadastro jsonb not null default '[]'::jsonb,
  add column previsto_revisado boolean not null default false,
  add column previsto_base_divergencia numeric;
alter table public.medico_demonstrativos add column cobertura_integral boolean not null default false;

create function medico_interno.normalizar_competencia_cirurgia() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.competencia is not distinct from old.competencia then return new; end if;
  if new.competencia ~ '^(0[1-9]|1[0-2])/[0-9]{4}$' then
    new.competencia := right(new.competencia,4) || '-' || left(new.competencia,2);
  end if;
  return new;
end;
$$;
revoke execute on function medico_interno.normalizar_competencia_cirurgia() from public, anon, authenticated;
create trigger aa_medico_normalizar_competencia before insert or update of competencia on public.medico_cirurgias
  for each row execute function medico_interno.normalizar_competencia_cirurgia();

create function medico_interno.versionar_cadastro_cirurgia() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if (to_jsonb(new) - array['demonstrativo_id','cobrada_em','cobrancas','revisao_cadastro','historico_cadastro'])
    is distinct from (to_jsonb(old) - array['demonstrativo_id','cobrada_em','cobrancas','revisao_cadastro','historico_cadastro']) then
    new.revisao_cadastro := old.revisao_cadastro + 1;
    if new.valor is distinct from old.valor and old.demonstrativo_id is not null and not old.previsto_revisado then
      new.previsto_revisado := true;
      new.previsto_base_divergencia := old.valor;
    end if;
  end if;
  return new;
end;
$$;
revoke execute on function medico_interno.versionar_cadastro_cirurgia() from public, anon, authenticated;
create trigger zz_medico_versionar_cadastro before update on public.medico_cirurgias
  for each row execute function medico_interno.versionar_cadastro_cirurgia();

create function public.editar_cadastro_cirurgia_medica(
  p_user_id uuid, p_id uuid, p_revisao integer, p_campos jsonb
) returns void language plpgsql security invoker set search_path = '' as $$
declare
  v_atual public.medico_cirurgias%rowtype;
  v_nova public.medico_cirurgias%rowtype;
  v_antes jsonb;
  v_depois jsonb;
  v_identidade boolean;
  v_bloqueada boolean;
  v_permitidos constant text[] := array[
    'hospital_id','data','competencia','paciente','procedimento','convenio','funcao','valor',
    'registro','atendimento','carteirinha','senha','tuss','observacao','hora'
  ];
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text,0));
  select * into v_atual from public.medico_cirurgias where id = p_id and user_id = p_user_id and not exemplo for update;
  if not found then raise exception 'cirurgia_inexistente' using errcode = 'P0001'; end if;
  if p_revisao is distinct from v_atual.revisao_cadastro then raise exception 'cirurgia_atualizada' using errcode = 'P0001'; end if;
  if jsonb_typeof(p_campos) is distinct from 'object'
    or exists (select 1 from jsonb_object_keys(p_campos) as k where not k = any(v_permitidos))
    then raise exception 'campos_invalidos' using errcode = '22023'; end if;
  v_nova := jsonb_populate_record(v_atual,p_campos);
  if p_campos ? 'competencia' and v_nova.competencia ~ '^(0[1-9]|1[0-2])/[0-9]{4}$' then
    v_nova.competencia := right(v_nova.competencia,4) || '-' || left(v_nova.competencia,2);
  end if;
  if v_nova.paciente is null or lower(trim(v_nova.paciente)) in ('','null','nulo','none','undefined')
    or v_nova.data is null or (not v_atual.confirmar and v_nova.data > (now() at time zone 'America/Sao_Paulo')::date)
    or (v_nova.valor is not null and (v_nova.valor not between 0 and 10000000 or v_nova.valor <> round(v_nova.valor,2)))
    or not exists (select 1 from public.medico_hospitais where id = v_nova.hospital_id and user_id = p_user_id and not exemplo)
    then raise exception 'campos_invalidos' using errcode = '22023'; end if;
  select jsonb_object_agg(k,to_jsonb(v_atual)->k), jsonb_object_agg(k,to_jsonb(v_nova)->k)
    into v_antes,v_depois from unnest(v_permitidos) as k
    where to_jsonb(v_atual)->k is distinct from to_jsonb(v_nova)->k;
  if v_depois is null then return; end if;
  v_identidade := v_depois ?| array['hospital_id','data','competencia','paciente','procedimento'];
  v_bloqueada := v_atual.demonstrativo_id is not null or v_atual.cobrada_em is not null
    or exists (select 1 from public.medico_demonstrativos d where d.user_id = p_user_id
      and d.itens @> jsonb_build_array(jsonb_build_object('cirurgia_id',p_id)))
    or exists (select 1 from public.medico_outbox o where o.user_id = p_user_id and (
      p_id = any(o.cirurgias_cobranca) or (o.acao = 'cobranca_demonstrativo' and o.status = 'processando'
        and o.destinatario is not null and o.hospital_id = v_atual.hospital_id
        and o.referencia = to_char(v_atual.data,'YYYY-MM'))));
  if v_bloqueada and v_identidade then
    raise exception 'identidade_exige_conferencia' using errcode = 'P0001';
  end if;
  if v_depois ?| array['hospital_id','data','paciente','procedimento','registro','hora','funcao','atendimento','tuss']
    and exists (select 1 from public.candidatas_cirurgia_medica(p_user_id,v_nova.hospital_id,to_jsonb(v_nova)) c where c.id <> p_id)
    then raise exception 'cirurgia_duplicada' using errcode = 'P0001'; end if;
  perform set_config('medico.agenda_operacao',p_id::text,true);
  update public.medico_cirurgias set
    hospital_id = v_nova.hospital_id, data = v_nova.data, competencia = v_nova.competencia,
    paciente = v_nova.paciente, procedimento = v_nova.procedimento, convenio = v_nova.convenio,
    funcao = v_nova.funcao, valor = v_nova.valor, registro = v_nova.registro, atendimento = v_nova.atendimento,
    carteirinha = v_nova.carteirinha, senha = v_nova.senha, tuss = v_nova.tuss,
    observacao = v_nova.observacao, hora = v_nova.hora, historico_cadastro = historico_cadastro ||
    jsonb_build_array(jsonb_build_object('cirurgia_id',p_id,'usuario_id',p_user_id,'em',clock_timestamp(),
      'origem','edicao','antes',v_antes,'depois',v_depois,'impacto',
      case when v_identidade then 'Identificação atualizada; vínculos anteriores preservados.'
        when v_depois ? 'valor' then 'Somente o previsto foi alterado.' else 'Complementação cadastral.' end))
    where id = p_id and user_id = p_user_id;
  perform set_config('medico.agenda_operacao','',true);
end;
$$;
revoke execute on function public.editar_cadastro_cirurgia_medica(uuid,uuid,integer,jsonb) from public, anon, authenticated;
grant execute on function public.editar_cadastro_cirurgia_medica(uuid,uuid,integer,jsonb) to service_role;

create or replace function medico_interno.complementar_cirurgia_importada(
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
      jsonb_build_array(jsonb_build_object('entrada_id',p_entrada_id,'origem',case when p_entrada_id is null then 'colar' else 'upload' end,'campos',v_campos))
    , historico_cadastro = historico_cadastro || jsonb_build_array(jsonb_build_object(
        'cirurgia_id',p_cirurgia_id,'usuario_id',p_user_id,'em',clock_timestamp(),
        'origem',case when p_entrada_id is null then 'colar' else 'upload' end,
        'antes',(select jsonb_object_agg(k,to_jsonb(v_c)->k) from unnest(v_campos) as k),
        'depois',(select jsonb_object_agg(k,to_jsonb(v_nova)->k) from unnest(v_campos) as k),
        'impacto','Complementação cadastral. Valores hospitalares preservados.'))
    where user_id = p_user_id and id = p_cirurgia_id;
  perform set_config('medico.agenda_operacao','',true);
end;
$$;

create or replace function public.cadastrar_cirurgias_medicas(p_user_id uuid, p_linhas jsonb)
returns setof public.medico_cirurgias language plpgsql security invoker set search_path = '' as $$
declare
  v_item jsonb;
  v_linha public.medico_cirurgias%rowtype;
  v_nova public.medico_cirurgias%rowtype;
  v_ids uuid[];
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 0));
  if coalesce(jsonb_array_length(p_linhas),0) not between 1 and 200 then
    raise exception 'linha_invalida' using errcode = '22023';
  end if;
  for v_item in select value from jsonb_array_elements(p_linhas) loop
    v_linha := jsonb_populate_record(null::public.medico_cirurgias, v_item);
    if not exists (select 1 from public.medico_hospitais where id = v_linha.hospital_id and user_id = p_user_id) then
      raise exception 'hospital_invalido' using errcode = '22023';
    end if;
    if v_linha.data is null or nullif(trim(v_linha.paciente),'') is null
      or lower(trim(v_linha.paciente)) in ('null','nulo','none','undefined')
      or (v_linha.valor is not null and (v_linha.valor not between 0 and 10000000
        or (v_item->>'valor')::numeric <> v_linha.valor)) then
      raise exception 'linha_invalida' using errcode = '22023';
    end if;
    select array(select id from public.candidatas_cirurgia_medica(p_user_id,v_linha.hospital_id,v_item) limit 2) into v_ids;
    if cardinality(v_ids) > 0 then
      if cardinality(v_ids) = 1 and v_linha.origem = 'whatsapp'
        and exists (select 1 from public.medico_cirurgias c where c.id = v_ids[1] and c.user_id = p_user_id
          and c.origem = 'demonstrativo' and not c.confirmar and c.cancelada_em is null
          and c.data = v_linha.data and lower(trim(c.paciente)) = lower(trim(v_linha.paciente))
          and lower(trim(c.procedimento)) = lower(trim(v_linha.procedimento))) then
        perform medico_interno.complementar_cirurgia_importada(p_user_id,v_ids[1],null,
          v_item || jsonb_build_object('previsto',v_linha.valor));
        select * into v_nova from public.medico_cirurgias where id = v_ids[1] and user_id = p_user_id;
        return next v_nova;
        continue;
      end if;
      raise exception 'cirurgia_em_conferencia' using errcode = 'P0001';
    end if;
    if v_linha.origem = 'whatsapp' and exists (select 1 from public.medico_cirurgias c
      where c.user_id = p_user_id and c.hospital_id = v_linha.hospital_id and c.origem = 'demonstrativo'
        and c.data = v_linha.data and lower(trim(c.paciente)) = lower(trim(v_linha.paciente))
        and lower(trim(c.procedimento)) = lower(trim(v_linha.procedimento))) then
      raise exception 'cirurgia_em_conferencia' using errcode = 'P0001';
    end if;
    insert into public.medico_cirurgias (user_id,hospital_id,data,paciente,procedimento,convenio,valor,origem,
      competencia,funcao,registro,atendimento,carteirinha,senha,tuss,hora,confirmar,observacao)
    values (p_user_id,v_linha.hospital_id,v_linha.data,v_linha.paciente,coalesce(v_linha.procedimento,''),
      coalesce(v_linha.convenio,''),v_linha.valor,coalesce(v_linha.origem,'manual'),
      coalesce(v_linha.competencia,''),coalesce(v_linha.funcao,''),coalesce(v_linha.registro,''),
      coalesce(v_linha.atendimento,''),coalesce(v_linha.carteirinha,''),coalesce(v_linha.senha,''),
      coalesce(v_linha.tuss,''),coalesce(v_linha.hora,''),coalesce(v_linha.confirmar,false),coalesce(v_linha.observacao,''))
      returning * into v_nova;
    return next v_nova;
  end loop;
end;
$$;
