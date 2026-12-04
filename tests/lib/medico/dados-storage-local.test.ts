import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  limparBackupsExpirados,
  recuperarPacoteDeDados,
  reiniciarDados,
  criarPacoteDeDados,
} from '@/lib/medico/dados';
import { BACKUPS_BUCKET, LIMITE_PARTE } from '@/lib/medico/backup-segmentado';

const estado = vi.hoisted(() => ({
  chave: process.env.MEDICO_TEST_LOCAL_SERVICE_ROLE,
  falharSegundaParte: false,
  falharLimpeza: false,
}));
vi.mock('@/lib/db/supabase', () => ({ getServerSupabase: () => db }));
// Suite opt-in. Endereço fixo para impedir execução contra produção.
const db = createClient('http://127.0.0.1:54321', estado.chave || 'ignorado', {
  auth: { persistSession: false, autoRefreshToken: false },
  global: {
    fetch(input, init) {
      const url = String(input);
      if (
        estado.falharSegundaParte &&
        init?.method === 'POST' &&
        /medico-backups\/.*-parte-2\.bin$/.test(url)
      )
        return Promise.resolve(
          Response.json({ message: 'falha sintética de upload' }, { status: 400 }),
        );
      if (
        estado.falharLimpeza &&
        init?.method === 'DELETE' &&
        url.endsWith('/object/medico-documentos')
      )
        return Promise.resolve(
          Response.json({ message: 'falha sintética de limpeza' }, { status: 400 }),
        );
      return fetch(input, init);
    },
  },
});

function semErro(resultado: { error: unknown }) {
  if (resultado.error) throw resultado.error;
}

function ok<T>(resultado: { data: T; error: unknown }): NonNullable<T> {
  semErro(resultado);
  if (resultado.data === null || resultado.data === undefined)
    throw new Error('resposta local vazia');
  return resultado.data;
}

async function novoMedico() {
  const resultado = await db.auth.admin.createUser({
    email: `teste-${randomUUID()}@example.test`,
    email_confirm: true,
  });
  if (resultado.error) throw resultado.error;
  return resultado.data.user.id;
}

async function documento(userId: string, bytes: Buffer) {
  const id = randomUUID();
  const caminho = `${userId}/${id}.pdf`;
  ok(
    await db.storage
      .from('medico-documentos')
      .upload(caminho, bytes, { contentType: 'application/pdf' }),
  );
  semErro(
    await db.from('medico_documentos').insert({
      id,
      user_id: userId,
      nome: 'teste.pdf',
      caminho,
      tipo: 'nota',
      tamanho: bytes.length,
    }),
  );
  return { id, caminho };
}

async function objetos(userId: string, op: string) {
  return ok(await db.storage.from(BACKUPS_BUCKET).list(`${userId}/${op}`));
}

async function expirar(userId: string, op: string) {
  semErro(
    await db
      .from('medico_reinicializacoes')
      .update({ backup_expira_em: new Date(0).toISOString() })
      .eq('id', op)
      .eq('user_id', userId),
  );
  await limparBackupsExpirados();
  expect(await objetos(userId, op)).toHaveLength(0);
}

describe.skipIf(!estado.chave)('reset e Storage em Supabase local', () => {
  beforeEach(() => {
    estado.falharSegundaParte = false;
    estado.falharLimpeza = false;
  });
  afterEach(() => {
    estado.falharSegundaParte = false;
    estado.falharLimpeza = false;
  });

  it('exporta e recupera um ZIP íntegro, preserva outro médico e expira todos os objetos', async () => {
    const [medico, outro] = await Promise.all([novoMedico(), novoMedico()]);
    const op = randomUUID();
    const original = Buffer.from('%PDF-1.7 teste');
    const doc = await documento(medico, original);
    const vizinho = await documento(outro, Buffer.from('outro médico'));
      semErro(
      await db.from('medico_entradas').insert(
        Array.from({ length: 105 }, (_, i) => ({
          user_id: medico,
          canal: 'email',
          origem_id: String(i),
          texto: 'entrada',
        })),
      ),
    );
    async function verificarZip(origem: AsyncIterable<Buffer>) {
      const partes: Buffer[] = [];
      for await (const parte of origem) partes.push(parte);
      const zip = await JSZip.loadAsync(Buffer.concat(partes), { checkCRC32: true });
      expect(await zip.file(`documentos/${doc.id}-teste.pdf`)?.async('nodebuffer')).toEqual(
        original,
      );
      expect(zip.file(`documentos/${vizinho.id}-teste.pdf`)).toBeNull();
      expect(
        JSON.parse((await zip.file('registros/medico_entradas.json')?.async('string'))!),
      ).toHaveLength(105);
    }
    await verificarZip(criarPacoteDeDados(medico));
    await expect(reiniciarDados(medico, op)).resolves.toMatchObject({
      contagens: { documentos: 1, entradas: 105 },
    });
    await verificarZip(recuperarPacoteDeDados(medico, op));
    await expect(recuperarPacoteDeDados(outro, op).next()).rejects.toThrow('backup_indisponivel');
    expect(
      ok(await db.storage.from('medico-documentos').download(vizinho.caminho)).size,
    ).toBeGreaterThan(0);
    await expirar(medico, op);
  }, 60_000);

  it('mantém os originais se o upload da segunda parte falha e limpa o backup parcial', async () => {
    const medico = await novoMedico();
    const op = randomUUID();
    for (let i = 0; i < 3; i++) await documento(medico, Buffer.alloc(17 * 1024 * 1024, i));
    estado.falharSegundaParte = true;
    await expect(reiniciarDados(medico, op)).rejects.toThrow('upload_backup_falhou');
    const dados = ok(await db.from('medico_documentos').select('id').eq('user_id', medico));
    expect(dados).toHaveLength(3);
    const operacao = ok(await db.from('medico_reinicializacoes').select('*').eq('id', op).single());
    expect(operacao).toMatchObject({ status: 'falhou', backup_verificado_em: null });
    expect((await objetos(medico, op)).map((objeto) => objeto.name)).toEqual([
      expect.stringMatching(/-parte-1\.bin$/),
    ]);
    await expirar(medico, op);
  }, 90_000);

  it('recusa exclusão sem verificação e reserva o mesmo id para apenas um trabalhador', async () => {
    const medico = await novoMedico();
    const op = randomUUID();
    const doc = await documento(medico, Buffer.from('arquivo protegido'));
    const ids = { p_user_id: medico, p_operacao_id: op };
    ok(await db.rpc('iniciar_reinicializacao_area_medica', ids));
    const concorrentes = await Promise.all(
      [randomUUID(), randomUUID()].map(async (token) => {
        const args = { ...ids, p_lease_token: token };
        const resultado = await db.rpc('reservar_reinicializacao_area_medica', args);
        expect(resultado.error).toBeNull();
        return resultado.data ? args : null;
      }),
    );
    const [dono] = concorrentes.filter((item) => item !== null);
    expect(concorrentes.filter(Boolean)).toHaveLength(1);
    const exclusao = await db.rpc('reiniciar_dados_area_medica', dono!);
    expect(exclusao.error?.message).toBe('backup_nao_concluido');
    expect(ok(await db.from('medico_documentos').select('id').eq('id', doc.id).single()).id).toBe(
      doc.id,
    );
    const falha = await db.rpc('falhar_reinicializacao_area_medica', {
      ...dono,
      p_erro_codigo: 'teste',
    });
    expect(falha.error).toBeNull();
  }, 30_000);

  it('verifica mais de 256 MiB no Storage e retoma uma limpeza interrompida', async () => {
    const medico = await novoMedico();
    const op = randomUUID();
    const bytes = Buffer.alloc(19 * 1024 * 1024, 17);
    for (let i = 0; i < 14; i++) await documento(medico, bytes);
    estado.falharLimpeza = true;
    await expect(reiniciarDados(medico, op)).rejects.toThrow('limpeza_storage_falhou');
    const objetosGravados = await objetos(medico, op);
    const partes = objetosGravados.filter((objeto) => objeto.name.endsWith('.bin'));
    expect(partes).toHaveLength(7);
    expect(partes.every((parte) => Number(parte.metadata?.size) <= LIMITE_PARTE)).toBe(true);
    const operacao = ok(
      await db
        .from('medico_reinicializacoes')
        .select('status, backup_verificado_em')
        .eq('id', op)
        .single(),
    );
    expect(operacao).toMatchObject({
      status: 'limpando_arquivos',
      backup_verificado_em: expect.any(String),
    });
    estado.falharLimpeza = false;
    await expect(reiniciarDados(medico, op)).resolves.toMatchObject({
      contagens: { documentos: 14 },
    });
    let recuperados = 0;
    for await (const parte of recuperarPacoteDeDados(medico, op)) recuperados += parte.length;
    expect(recuperados).toBeGreaterThan(256 * 1024 * 1024);
    await expirar(medico, op);
  }, 180_000);
});
