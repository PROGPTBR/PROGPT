\ir verificar-experiencia.sql
\if :pagamentos_pendentes
  do $$ begin raise exception 'Schema de pagamentos ausente na base fiscal.'; end $$;
\endif

do $$
declare
  f oid;
begin
  if to_regprocedure('public.conciliar_autorizacao_recebida(uuid,uuid,timestamptz,jsonb,jsonb)') is null
      or to_regprocedure('public.editar_cadastro_cirurgia_medica(uuid,uuid,integer,jsonb)') is null then
    raise exception 'Schema de produção incompatível com a publicação das etapas 3 e 4.';
  end if;
  f := to_regprocedure('public.vincular_evidencia_nota_medica(uuid,uuid,uuid,text,date,numeric,numeric,text,text,text,jsonb)');
  if f is null or to_regclass('public.medico_nota_evidencias') is null
      or not has_function_privilege('service_role', f, 'EXECUTE')
      or has_function_privilege('anon', f, 'EXECUTE')
      or has_function_privilege('authenticated', f, 'EXECUTE') then
    raise exception 'Privilégios ou objetos fiscais incompatíveis.';
  end if;
end
$$;
