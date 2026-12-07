import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const db = new PGlite();
const user = randomUUID();
const outro = randomUUID();
const hospital = randomUUID();
const lease = new Date(Date.now() + 60 * 60_000).toISOString();
const hospitalEmail = 'recebiveis@hospital.exemplo.test';
const valores = [2500, 2500, 2000, 1500, 1500];
const base = valores.map((previsto, i) => ({
  hospital_id: hospital, competencia: '08/2025', paciente: `Pessoa Fictícia ${i + 1}`,
  data: `2025-08-0${i + 1}`, procedimento: `Cirurgia ${i + 1}`,
  registro: `G-${i + 1}`, convenio: '', previsto: previsto as number | null, autorizado: null as number | null,
}));

beforeAll(async () => {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create schema storage;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql as 'select null::uuid';
    create table storage.buckets(id text primary key, name text, public boolean, file_size_limit int, allowed_mime_types text[]);
    create table storage.objects(bucket_id text);
  `);
  const dir = join(process.cwd(), 'supabase', 'migrations');
  const arquivos = (await readdir(dir)).filter((f) =>
    /^(000000000000(66|67|68|69|71|72|74|76|77|79)_|20261203202758_|20261204164507_|20261207002142_)/.test(f),
  ).sort();
  for (const arquivo of arquivos) await db.exec(await readFile(join(dir, arquivo), 'utf8'));
  await db.query('insert into auth.users values ($1), ($2)', [user, outro]);
  await db.query('insert into medico_hospitais (id, user_id, nome, email) values ($1, $2, $3, $4)', [hospital, user, 'Hospital Exemplo', hospitalEmail]);
  await db.query("insert into medico_automacao_config (user_id, estado) values ($1, 'ativa'), ($2, 'ativa')", [user, outro]);
  await db.query("insert into medico_config (user_id, documentos_auto, encaminhadores_documentos) values ($1, true, array['doutor@gmail.com']), ($2, true, '{}')", [user, outro]);
}, 30_000);

afterAll(async () => { await db.close(); });

async function entrada(dono = user, remetente: string | null = hospitalEmail) {
  const id = randomUUID();
  await db.query(`insert into medico_entradas (id, user_id, canal, origem_id, texto, processar_em, remetente_verificado, autenticacao_consultada)
    values ($1, $2, 'email', $1::uuid::text, '', $3, $4, true)`, [id, dono, lease, remetente]);
  return id;
}

async function aplicar(id: string, tipo: string, linhas: typeof base, dono = user) {
  const result = await db.query<{ ok: boolean }>(`
    select aplicar_documento_medico($1, $2, $3, $4::jsonb, $5::jsonb) as ok
  `, [dono, id, lease, JSON.stringify({ tipo }), JSON.stringify(linhas)]);
  return result.rows[0]!.ok;
}

async function saldos() {
  const result = await db.query(`
    select (select sum(valor)::int from medico_cirurgias where user_id = $1) previsto,
      (select sum(valor_total)::int from medico_demonstrativos where user_id = $1) autorizado,
      (select coalesce(sum(valor), 0)::int from medico_cirurgias where user_id = $1 and demonstrativo_id is null) pendente,
      (select count(*)::int from medico_demonstrativos where user_id = $1 and (nota_emitida_em is not null or pago_em is not null)) emitidos_ou_pagos
  `, [user]);
  return result.rows[0];
}

describe('conciliação no PostgreSQL descartável', () => {
  it('registra R$ 10.000 previstos, autoriza R$ 7.000 e mantém R$ 3.000 até o complementar de outro mês', async () => {
    const cirurgias = await entrada();
    expect(await aplicar(cirurgias, 'cirurgias', base)).toBe(true);
    expect(await aplicar(cirurgias, 'cirurgias', base)).toBe(false);
    expect(await aplicar(await entrada(), 'cirurgias', base)).toBe(true);
    expect(await saldos()).toMatchObject({ previsto: 10_000, autorizado: null, pendente: 10_000 });
    const parcial = base.slice(0, 3).map((l) => ({ ...l, competencia: '09/2025', autorizado: l.previsto }));
    const id = await entrada();
    expect(await aplicar(id, 'autorizacao', parcial)).toBe(true);
    expect(await aplicar(id, 'autorizacao', parcial)).toBe(false);
    await expect(aplicar(await entrada(), 'autorizacao', parcial)).rejects.toThrow('conferencia_necessaria');
    expect(await saldos()).toEqual({ previsto: 10_000, autorizado: 7000, pendente: 3000, emitidos_ou_pagos: 0 });
    const complementar = base.slice(3).map((l) => ({ ...l, competencia: '10/2025', autorizado: l.previsto }));
    expect(await aplicar(await entrada(), 'complementar', complementar)).toBe(true);
    expect(await saldos()).toEqual({ previsto: 10_000, autorizado: 10_000, pendente: 0, emitidos_ou_pagos: 0 });
  });

  it('rejeita linhas incompletas e recursos de outro médico sem consumir a entrada', async () => {
    const id = await entrada();
    expect(await aplicar(id, 'cirurgias', base, outro)).toBe(false);
    await expect(aplicar(await entrada(outro), 'cirurgias', base, outro)).rejects.toThrow('linha_invalida');
    await expect(aplicar(id, 'cirurgias', [{ ...base[0]!, paciente: 'null', procedimento: '' }])).rejects.toThrow('linha_invalida');
    const result = await db.query('select tratado_em from medico_entradas where id = $1', [id]);
    expect(result.rows[0]).toEqual({ tratado_em: null });
    const permissoes = await db.query(`
      select has_function_privilege('authenticated', 'aplicar_documento_medico(uuid, uuid, timestamptz, jsonb, jsonb)', 'execute') as cliente,
        has_function_privilege('service_role', 'aplicar_documento_medico(uuid, uuid, timestamptz, jsonb, jsonb)', 'execute') as servidor
    `);
    expect(permissoes.rows[0]).toEqual({ cliente: false, servidor: true });
  });

  it('confirma manualmente uma só vez e consome a entrada na mesma transação', async () => {
    const id = await entrada();
    await db.query("update medico_entradas set processar_em = null, leitura = '{\"tipo\":\"autorizacao\"}' where id = $1", [id]);
    const item = { data: '2025-11-01', paciente: 'Pessoa da Conferência', procedimento: 'Cirurgia X', valor: 110 as number | null, cirurgia_id: null as string | null };
    const salvar = (origem: string | null, itens = [item], total: number | null = 110) => db.query(`
      select confirmar_demonstrativo_medico($1, $2, $3, '11/2025', '2025-11-25', $4, $5, false) as resultado
    `, [user, hospital, origem, total, JSON.stringify(itens)]);
    await expect(salvar(id, [{ ...item, procedimento: '' }])).rejects.toThrow('linha_invalida');
    await expect(salvar(id, [{ ...item, valor: null }])).rejects.toThrow('linha_invalida');
    await expect(salvar(id, [item], null)).rejects.toThrow('total_inconsistente');
    await expect(salvar(id, [item], 111)).rejects.toThrow('total_inconsistente');
    const { rows } = await db.query<{ id: string }>('select id from medico_cirurgias where user_id = $1 limit 1', [user]);
    await expect(salvar(id, [{ ...item, cirurgia_id: rows[0]!.id }])).rejects.toThrow('cirurgia_nao_corresponde');
    expect((await salvar(id)).rows[0]).toMatchObject({ resultado: { id: expect.any(String), criadas: 0 } });
    await expect(salvar(id)).rejects.toThrow('entrada_indisponivel');
    await expect(salvar(null)).rejects.toThrow('demonstrativo_duplicado');
  });

  it('respeita a pausa e aplica a leitura depois da reativação', async () => {
    const id = await entrada();
    await db.query("update medico_automacao_config set estado = 'pausada' where user_id = $1", [user]);
    await expect(aplicar(id, 'cirurgias', base)).rejects.toThrow('automacao_inativa');
    await db.query("update medico_automacao_config set estado = 'ativa' where user_id = $1", [user]);
    expect(await aplicar(id, 'cirurgias', base)).toBe(true);
  });

  it('aceita upload autenticado do dono sem simular remetente e mantém as regras financeiras', async () => {
    const id = randomUUID();
    const documento = randomUUID();
    await db.query(`insert into medico_entradas
      (id, user_id, canal, origem_id, texto, processar_em, autenticacao_consultada, contexto, leitura)
      values ($1, $2, 'upload', $3, '', $4, true, $5::jsonb, '{"tipo":"cirurgias"}'::jsonb)`, [
      id, user, `sha256:${'c'.repeat(64)}`, lease,
      JSON.stringify({ tipo: 'cirurgias', hospital_id: hospital, competencia: '08/2025' }),
    ]);
    await db.query("update medico_automacao_config set estado = 'pausada' where user_id = $1", [user]);
    await db.query('update medico_config set documentos_auto = false where user_id = $1', [user]);
    const linha = [{ ...base[0]!, data: '2025-08-20', paciente: 'Pessoa Upload', procedimento: 'Cirurgia Upload', registro: 'UPLOAD-1' }];
    await expect(aplicar(id, 'cirurgias', linha)).rejects.toThrow('documento_invalido');
    const { rows } = await db.query<{ caminho: string }>(
      'select reservar_original_medico($1, $2, $3, $4, $5) as caminho', [user, id, lease, documento, 'c'.repeat(64)],
    );
    await db.query('select registrar_original_medico($1, $2, $3, $4::jsonb, $5, $6, $7)', [
      user, id, lease, JSON.stringify({ id: documento, nome: 'teste.xlsx', tipo: 'cirurgias' }), rows[0]!.caminho, 'application/octet-stream', 42,
    ]);
    await db.query('update medico_entradas set processar_em = $2 where id = $1', [id, lease]);
    expect(await aplicar(id, 'cirurgias', linha)).toBe(true);
    const origem = await db.query('select origem from medico_cirurgias where user_id = $1 and registro = $2', [user, 'UPLOAD-1']);
    expect(origem.rows[0]).toEqual({ origem: 'upload' });
    await db.query("update medico_automacao_config set estado = 'ativa' where user_id = $1", [user]);
    await db.query('update medico_config set documentos_auto = true where user_id = $1', [user]);
    expect(await aplicar(await entrada(), 'cirurgias', linha)).toBe(true);
    const duplicadas = await db.query('select origem from medico_cirurgias where user_id = $1 and registro = $2', [user, 'UPLOAD-1']);
    expect(duplicadas.rows).toEqual([{ origem: 'upload' }]);
  });

  it('exige autorização individual e trata zero como valor informado', async () => {
    const linha = [{ ...base[0]!, registro: 'ZERO', procedimento: 'Outro ato', previsto: 0 }];
    await expect(aplicar(await entrada(user, null), 'cirurgias', linha)).rejects.toThrow('remetente_nao_autorizado');
    await expect(aplicar(await entrada(user, 'remetente@desconhecido.test'), 'cirurgias', linha)).rejects.toThrow('remetente_nao_autorizado');
    const id = await entrada(user, 'doutor@gmail.com');
    await db.query('update medico_config set documentos_auto = false where user_id = $1', [user]);
    await expect(aplicar(id, 'cirurgias', linha)).rejects.toThrow('documentos_desativados');
    await db.query('update medico_config set documentos_auto = true where user_id = $1', [user]);
    await expect(aplicar(id, 'cirurgias', [{ ...linha[0]!, previsto: null }])).rejects.toThrow('linha_invalida');
    expect(await aplicar(id, 'cirurgias', linha)).toBe(true);
    await expect(aplicar(await entrada(), 'autorizacao', linha)).rejects.toThrow('linha_invalida');
  });

  it('aceita atos distintos no mesmo dia e recusa duplicidade manual de ato automático', async () => {
    const manual = (linhas: object[]) => db.query('select * from cadastrar_cirurgias_medicas($1,$2)', [user, JSON.stringify(linhas)]);
    const [cirurgia] = base;
    await expect(manual([cirurgia!])).rejects.toThrow('cirurgia_em_conferencia');
    expect((await manual([{ ...cirurgia, registro: 'OUTRA-GUIA', valor: 0 }])).rows).toHaveLength(1);
    expect((await manual([{ ...cirurgia, registro: 'OUTRA-GUIA', procedimento: 'Complemento cirúrgico' }])).rows).toHaveLength(1);
  });

  it('arquiva o mesmo original uma só vez e bloqueia a aplicação durante o reset', async () => {
    const id = await entrada();
    const doc = randomUUID();
    const sha = 'b'.repeat(64);
    const reservar = () => db.query<{ caminho: string }>('select reservar_original_medico($1,$2,$3,$4,$5) as caminho', [user, id, lease, doc, sha]);
    const { rows: [reserva] } = await reservar();
    expect((await reservar()).rows[0]).toEqual(reserva);
    const guardar = () => db.query(`
      select registrar_original_medico($1, $2, $3, $4, $5, 'application/octet-stream', 100) as ok
    `, [user, id, lease, JSON.stringify({ id: doc, nome: 'original.xlsx', tipo: 'cirurgias' }), reserva!.caminho]);
    expect((await guardar()).rows[0]).toEqual({ ok: true });
    expect((await guardar()).rows[0]).toEqual({ ok: true });
    const res = await db.query('select jsonb_array_length(anexos_guardados) as total from medico_entradas where id = $1', [id]);
    expect(res.rows[0]).toEqual({ total: 1 });
    const anterior = await saldos();
    const pendente = (await db.query<{ caminho: string }>('select reservar_original_medico($1,$2,$3,$4,$5) as caminho',
      [user, id, lease, randomUUID(), 'a'.repeat(64)])).rows[0]!.caminho;
    await db.query('select iniciar_reinicializacao_area_medica($1, $2)', [user, randomUUID()]);
    expect((await db.query('select estado from medico_originais_upload where caminho = $1', [pendente])).rows[0]).toEqual({ estado: 'cancelado' });
    const depois = await db.query('select reservar_original_medico($1,$2,$3,$4,$5) as caminho', [user, id, lease, randomUUID(), sha]);
    expect(depois.rows[0]).toEqual({ caminho: null });
    await expect(aplicar(id, 'cirurgias', base)).rejects.toThrow('automacao_inativa');
    expect(await saldos()).toEqual(anterior);
  });
});
