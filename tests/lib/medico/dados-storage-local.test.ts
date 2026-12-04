import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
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
import { retomarOriginalRecebido, limparOriginaisInterrompidos } from '@/lib/medico/documentos';
import { processarDocumentosRecebidos } from '@/lib/medico/processar-documentos';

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

  async function entradaDoTeste(userId: string, remetente = 'teste@hospital.example.test') {
    const id = randomUUID();
    const lease = new Date(Date.now() + 10 * 60_000).toISOString();
    semErro(await db.from('medico_entradas').insert({
      id, user_id: userId, canal: 'email', origem_id: randomUUID(), texto: '',
      processar_em: lease, remetente_verificado: remetente, autenticacao_consultada: true,
    }));
    return { id, lease };
  }

  it('reprocessa o XLSX de produção já arquivado no Storage, sem baixar de novo do Resend', async () => {
    const userId = await novoMedico();
    const { id } = await entradaDoTeste(userId);
    const hospitalId = randomUUID();
    const bytes = await readFile('tests/fixtures/medico/01_planilha_cirurgias_teste.xlsx');
    const anexo = { id: 'anexo-xlsx-teste', filename: '01_planilha_cirurgias_teste.xlsx', content_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
    semErro(await db.from('medico_hospitais').insert({ id: hospitalId, user_id: userId, nome: 'Hospital Itaipu', email: 'teste@hospital.example.test' }));
    semErro(await db.from('medico_config').insert({ user_id: userId, documentos_auto: true }));
    semErro(await db.from('medico_automacao_config').insert({ user_id: userId, estado: 'ativa' }));
    const reagendar = () => db.from('medico_entradas').update({ processar_em: new Date(0).toISOString() }).eq('id', id);
    const realFetch = globalThis.fetch;
    let consultasExternas = 0;
    let offline = false;
    try {
      vi.stubEnv('RESEND_API_KEY', 'somente-teste');
      vi.stubEnv('AREA_MEDICA_DOCUMENTOS_AUTO', 'false');
      vi.stubEnv('AREA_MEDICA_DOCUMENTOS_PILOTOS', userId);
      vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.origin === 'http://127.0.0.1:54321') return realFetch(input, init);
        consultasExternas++;
        if (offline) throw new Error('O reprocessamento deveria usar só o Storage local.');
        if (url.hostname === 'anexos.example.test') return Promise.resolve(new Response(Uint8Array.from(bytes)));
        if (url.hostname !== 'api.resend.com') throw new Error('Host inesperado no teste.');
        if (url.pathname.endsWith('/attachments')) return Promise.resolve(Response.json({ data: [anexo] }));
        return Promise.resolve(Response.json({ ...anexo, download_url: 'https://anexos.example.test/original' }));
      });
      semErro(await reagendar());
      await processarDocumentosRecebidos();
      const docs = ok(await db.from('medico_documentos').select('caminho').eq('user_id', userId));
      expect(docs).toHaveLength(1);
      const original = ok(await db.storage.from('medico-documentos').download(docs[0]!.caminho));
      expect(Buffer.from(await original.arrayBuffer())).toEqual(bytes);
      expect(consultasExternas).toBe(3);
      expect(ok(await db.from('medico_cirurgias').select('id').eq('user_id', userId))).toHaveLength(0);

      offline = true;
      vi.stubEnv('AREA_MEDICA_DOCUMENTOS_AUTO', 'true');
      semErro(await reagendar());
      await processarDocumentosRecebidos();
      const cirurgias = ok(await db.from('medico_cirurgias').select('registro, valor, hospital_id, competencia')
        .eq('user_id', userId).order('registro'));
      expect(cirurgias.map((c) => [c.registro, Number(c.valor)])).toEqual([
        ['TESTE-001', 2500], ['TESTE-002', 2000], ['TESTE-003', 2500], ['TESTE-004', 1800], ['TESTE-005', 1200],
      ]);
      expect(cirurgias.every((c) => c.hospital_id === hospitalId && c.competencia === '11/2026')).toBe(true);
      expect(consultasExternas).toBe(3);
      expect(ok(await db.from('medico_entradas').select('tratado_em').eq('id', id).single()).tratado_em).toEqual(expect.any(String));
      await processarDocumentosRecebidos();
      expect(ok(await db.from('medico_cirurgias').select('id').eq('user_id', userId))).toHaveLength(5);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  }, 30_000);

  it('recupera um upload interrompido com o mesmo conteúdo antes de registrar o original', async () => {
    const userId = await novoMedico();
    const { id, lease } = await entradaDoTeste(userId);
    const arquivo = { nome: 'original.xlsx', mime: 'application/octet-stream', buf: Buffer.from('original de teste') };
    const doc = { id: randomUUID(), nome: arquivo.nome, tipo: 'desconhecido' as const };
    const sha = createHash('sha256').update(arquivo.buf).digest('hex');
    const path = ok(await db.rpc('reservar_original_medico', {
      p_user_id: userId, p_entrada_id: id, p_lease: lease, p_id: doc.id, p_sha256: sha,
    }));
    ok(await db.storage.from('medico-documentos').upload(path, arquivo.buf));
    expect(ok(await db.from('medico_documentos').select('id').eq('id', doc.id))).toHaveLength(0);
    const novaLease = new Date(Date.parse(lease) + 10_000).toISOString();
    semErro(await db.from('medico_entradas').update({ processar_em: novaLease }).eq('id', id));
    await expect(retomarOriginalRecebido(userId, id, novaLease, doc, arquivo.mime)).resolves.toEqual(arquivo);
    const salvo = ok(await db.from('medico_documentos').select('caminho').eq('id', doc.id).single());
    expect(salvo.caminho).toBe(path);
    expect((await db.from('medico_originais_upload').select('estado').eq('caminho', path).single()).data?.estado).toBe('gravado');
  }, 30_000);

  it('cancela o upload no reset e limpa um objeto que chegou depois da reinicialização', async () => {
    const userId = await novoMedico();
    const { id, lease } = await entradaDoTeste(userId);
    const doc = randomUUID();
    const bytes = Buffer.from('arquivo sintético anterior à reinicialização');
    const sha = createHash('sha256').update(bytes).digest('hex');
    const reserva = { p_user_id: userId, p_entrada_id: id, p_lease: lease, p_id: doc, p_sha256: sha };
    const path = ok(await db.rpc('reservar_original_medico', reserva));
    await reiniciarDados(userId, randomUUID());
    expect((await db.rpc('reservar_original_medico', reserva)).data).toBeNull();
    ok(await db.storage.from('medico-documentos').upload(path, bytes));
    const registrar = await db.rpc('registrar_original_medico', {
      p_user_id: userId, p_entrada_id: id, p_lease: lease, p_anexo: { id: doc, nome: 'original.xlsx' },
      p_caminho: path, p_tamanho: bytes.length, p_mime: 'application/octet-stream',
    });
    semErro(registrar);
    expect(registrar.data).toBe(false);
    semErro(await db.from('medico_originais_upload').update({ limpar_em: new Date(0).toISOString() }).eq('caminho', path));
    await limparOriginaisInterrompidos();
    expect((await db.storage.from('medico-documentos').download(path)).error).not.toBeNull();
    const nova = await entradaDoTeste(userId);
    const reenvio = await db.rpc('reservar_original_medico', {
      ...reserva, p_entrada_id: nova.id, p_lease: nova.lease, p_id: randomUUID(),
    });
    expect(reenvio.error?.message).toBe('original_descartado_em_reset');
  }, 45_000);

  it('serializa cadastro manual e automático em chamadas PostgREST concorrentes', async () => {
    const userId = await novoMedico();
    const hospitalId = randomUUID();
    semErro(await db.from('medico_hospitais').insert({ id: hospitalId, user_id: userId, nome: 'Itaipu sintético', email: 'teste@hospital.example.test' }));
    semErro(await db.from('medico_config').insert({ user_id: userId, documentos_auto: true }));
    semErro(await db.from('medico_automacao_config').insert({ user_id: userId, estado: 'ativa' }));
    const { id, lease } = await entradaDoTeste(userId);
    const linha = { hospital_id: hospitalId, paciente: 'Pessoa Exemplo', procedimento: 'Ato de teste', registro: 'GUIA-1', data: '2025-08-02', valor: 900 };
    const [manual, automatico] = await Promise.all([
      db.rpc('cadastrar_cirurgias_medicas', { p_user_id: userId, p_linhas: [linha] }),
      db.rpc('aplicar_documento_medico', {
        p_user_id: userId, p_entrada_id: id, p_lease: lease, p_leitura: { tipo: 'cirurgias' },
        p_linhas: [{ ...linha, previsto: linha.valor }],
      }),
    ]);
    semErro(automatico);
    expect(automatico.data).toBe(true);
    expect([null, 'cirurgia_em_conferencia']).toContain(manual.error?.message ?? null);
    expect(ok(await db.from('medico_cirurgias').select('id').eq('user_id', userId))).toHaveLength(1);
  }, 30_000);

  it('exporta e recupera um ZIP íntegro, preserva outro médico e expira todos os objetos', async () => {
    const [medico, outro] = await Promise.all([novoMedico(), novoMedico()]);
    const op = randomUUID();
    const original = Buffer.from('%PDF-1.7 teste');
    const doc = await documento(medico, original);
    const vizinho = await documento(outro, Buffer.from('outro médico'));
    semErro(await db.from('medico_config').insert({
      user_id: medico, documentos_auto: true, encaminhadores_documentos: ['medico@gmail.com'], grupo_jid: 'grupo-de-teste',
    }));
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
    expect(ok(await db.from('medico_config').select('documentos_auto, encaminhadores_documentos, grupo_jid').eq('user_id', medico).single()))
      .toEqual({ documentos_auto: true, encaminhadores_documentos: ['medico@gmail.com'], grupo_jid: 'grupo-de-teste' });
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
