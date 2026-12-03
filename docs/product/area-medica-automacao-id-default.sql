-- Diagnóstico para produção. O esperado é uuid, NOT NULL, PK (id) e
-- gen_random_uuid() como DEFAULT. Com esse resultado, pare após o SELECT.
select format_type(a.atttypid, a.atttypmod) as tipo,
       a.attnotnull as not_null,
       pg_get_expr(d.adbin, d.adrelid) as valor_default,
       exists (
         select 1 from pg_constraint c
         where c.conrelid = a.attrelid and c.contype = 'p'
           and c.conkey = array[a.attnum]
       ) as chave_primaria
from pg_attribute a
left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
where a.attrelid = to_regclass('public.medico_automacao_atividades')
  and a.attname = 'id' and not a.attisdropped;

-- Execute este bloco separadamente somente se o diagnóstico mostrar DEFAULT
-- ausente. Nenhum registro, constraint, política ou permissão é modificado.
begin;
set local lock_timeout = '5s';
lock table public.medico_automacao_atividades in access exclusive mode;

do $$
begin
  if not exists (
    select 1
    from pg_attribute a
    join pg_constraint c on c.conrelid = a.attrelid and c.contype = 'p'
      and c.conkey = array[a.attnum]
    where a.attrelid = 'public.medico_automacao_atividades'::regclass
      and a.attname = 'id' and not a.attisdropped
      and a.atttypid = 'uuid'::regtype and a.attnotnull
  ) then
    raise exception 'Esperado id uuid NOT NULL como chave primária da tabela de atividades';
  end if;

  if not exists (
    select 1 from pg_attrdef d
    join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
    where d.adrelid = 'public.medico_automacao_atividades'::regclass and a.attname = 'id'
  ) then
    alter table public.medico_automacao_atividades
      alter column id set default gen_random_uuid();
  end if;
end $$;

commit;
