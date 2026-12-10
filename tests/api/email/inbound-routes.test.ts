import crypto from 'node:crypto';
import ExcelJS from 'exceljs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { POST as comprador } from '@/app/api/assistants/comprador/inbound/route';
import { POST as proc2pay } from '@/app/api/proc2pay/inbound/route';
import { analyzeComprador } from '@/lib/assistants/comprador';
import { structureRequisicaoFromText } from '@/lib/proc2pay/intake';
import { lerConfirmacaoGmail } from '@/lib/medico/gmail';
import { executarAutomacoesAgendadas } from '@/lib/medico/automacao';

const dbFetch = vi.hoisted(() => vi.fn<typeof fetch>());
vi.mock('@/lib/db/supabase', async () => {
  const { createClient } = await vi.importActual<typeof import('@supabase/supabase-js')>('@supabase/supabase-js');
  const db = createClient('https://db.exemplo.test', 'chave-ficticia', { global: { fetch: dbFetch } });
  return { getServerSupabase: () => db };
});
vi.mock('@/lib/assistants/comprador', () => ({ analyzeComprador: vi.fn() }));
vi.mock('@/lib/proc2pay/intake', () => ({ structureRequisicaoFromText: vi.fn() }));
vi.mock('@/lib/billing/subscription', () => ({ isPro: async () => true }));
vi.mock('@/lib/observability/api-usage', () => ({ recordApiUsage: vi.fn() }));

const userA = '12345678-1111-4111-8111-123456789abc';
const userB = '12345678-2222-4222-8222-123456789abc';
const alias = (prefix: string, id: string) => prefix + '-' + id.replaceAll('-', '') + '@entrada.exemplo.test';
const secretBytes = Buffer.from('segredo-ficticio-exclusivo-para-testes');
const secret = 'whsec_' + secretBytes.toString('base64');
const emailId = 'email-ficticio-01';
const hospital = 'Hospital fictício <contato@hospital.exemplo.test>';

function delivery(to: string, from = hospital, id = emailId, receivedFor?: string[]) {
  const body = JSON.stringify({
    type: 'email.received',
    data: { email_id: id, to: [to], from, subject: 'Demonstrativo fictício', received_for: receivedFor },
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const msgId = 'msg-ficticio';
  const sig = crypto.createHmac('sha256', secretBytes).update([msgId, timestamp, body].join('.')).digest('base64');
  return new Request('https://app.exemplo.test', {
    method: 'POST',
    body,
    headers: { 'svix-id': msgId, 'svix-timestamp': timestamp, 'svix-signature': 'v1,' + sig },
  });
}

type Row = Record<string, unknown>;
const entradas = new Map<string, Row>();
const procuras: URL[] = [];
const cotacoes = new Map<string, Row>();
const processos = new Map<string, Row>();
const arquivos = new Map<string, Buffer>();
const documentos = new Map<string, Row>();
const aplicacoes: Row[] = [];
const resendFetch = vi.fn<typeof fetch>();
let erroDeGravacao = false;

function bancoFicticio() {
  dbFetch.mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    procuras.push(url);
    const tabela = url.pathname.split('/').at(-1);
    const eq = (campo: string) => url.searchParams.get(campo)?.slice(3);
    const dono = eq('user_id');
    const method = init?.method;
    if (url.pathname.includes('/storage/v1/object/')) {
      const caminho = url.pathname.split('/medico-documentos/')[1]!;
      if (method === 'POST') {
        arquivos.set(caminho, Buffer.from(init!.body as Buffer));
        return Response.json({ Key: caminho, Id: 'objeto-ficticio' });
      }
      const arquivo = arquivos.get(caminho);
      return arquivo ? new Response(Uint8Array.from(arquivo)) : new Response(null, { status: 404 });
    }
    if (tabela === 'registrar_original_medico') {
      const row = JSON.parse(String(init?.body)) as Row;
      const anexo = row.p_anexo as Row;
      documentos.set(String(anexo.id), { nome: anexo.nome, mime: row.p_mime, caminho: row.p_caminho, user_id: row.p_user_id });
      return Response.json(true);
    }
    if (tabela === 'reservar_original_medico') {
      const row = JSON.parse(String(init?.body)) as Row;
      expect([...arquivos.keys()].some((path) => path.endsWith(String(row.p_id)))).toBe(false);
      return Response.json(`${row.p_user_id}/inbound/${row.p_id}-ficticio`);
    }
    if (tabela === 'reservar_limpeza_originais_medicos') return Response.json([]);
    if (tabela === 'aplicar_documento_medico') {
      const row = JSON.parse(String(init?.body)) as Row;
      aplicacoes.push(row);
      const entrada = [...entradas.values()].find((e) => e.user_id === row.p_user_id && e.id === row.p_entrada_id)!;
      Object.assign(entrada, { tratado_em: new Date().toISOString(), processar_em: null, leitura: row.p_leitura });
      return Response.json(true);
    }
    if (tabela === 'medico_reinicializacoes' || tabela === 'medico_automacao_config') return Response.json([]);
    if (tabela === 'medico_documentos') {
      const doc = documentos.get(eq('id') ?? '');
      return Response.json(doc?.user_id === dono && doc ? [doc] : []);
    }
    if (tabela === 'medico_hospitais') return Response.json([{ id: 'hospital-' + dono, nome: 'Hospital Exemplo' }]);
    if (tabela === 'comprador_settings') return Response.json([{ user_id: userA, auto_draft: false }]);
    if (tabela === 'profiles') return Response.json([{ id: eq('id') }]);
    if (tabela === 'medico_entradas') {
      if (method === 'GET') {
        if (url.searchParams.get('processar_em') === 'is.null') {
          return Response.json([...entradas.values()].filter((e) => !e.tratado_em && !e.processar_em && !e.autenticacao_consultada && !e.leitura));
        }
        if (url.searchParams.get('processar_em')?.startsWith('lte.')) {
          const agora = url.searchParams.get('processar_em')!.slice(4);
          return Response.json([...entradas.values()].filter((e) => !e.tratado_em && e.processar_em && String(e.processar_em) <= agora));
        }
        const row = entradas.get([dono, eq('canal'), eq('origem_id')].join('/'));
        return Response.json(row ? [row] : []);
      }
      if (method === 'PATCH') {
        const fila = url.searchParams.get('processar_em');
        const row = [...entradas.values()].find((e) => e.id === eq('id') && e.user_id === dono && !e.tratado_em
          && (fila === 'is.null' ? e.processar_em == null : e.processar_em === eq('processar_em')));
        if (row) Object.assign(row, JSON.parse(String(init?.body)));
        return url.searchParams.has('select') ? Response.json(row ? [row] : []) : new Response(null, { status: 204 });
      }
      if (erroDeGravacao) return Response.json({ code: 'XX000' }, { status: 400 });
      const row = JSON.parse(String(init?.body)) as Row;
      const key = [row.user_id, row.canal, row.origem_id].join('/');
      expect(url.searchParams.get('on_conflict')).toBe('user_id,canal,origem_id');
      expect(new Headers(init?.headers).get('Prefer')).toContain('resolution=ignore-duplicates');
      if (!entradas.has(key)) entradas.set(key, { tentativas: 0, anexos_listados: false, ...row, id: 'entrada-' + entradas.size });
      return new Response(null, { status: 201 });
    }
    const rows = tabela === 'comprador_quotes' ? cotacoes : processos;
    if (method === 'GET') {
      return Response.json([...rows.values()].filter((row) =>
        row.user_id === dono && (tabela === 'comprador_quotes'
          ? row.inbound_email_id === eq('inbound_email_id')
          : (row.context as Row).inbound_email_id === eq('context->>inbound_email_id')),
      ));
    }
    if (method === 'POST') {
      const row = JSON.parse(String(init?.body)) as Row;
      if (rows.has(String(row.id))) return Response.json({ code: '23505', message: 'ID duplicado' }, { status: 409 });
      rows.set(String(row.id), row);
      return Response.json(row);
    }
    return new Response(null, { status: 204 });
  });
}

beforeEach(() => {
  entradas.clear();
  cotacoes.clear();
  processos.clear();
  arquivos.clear();
  documentos.clear();
  aplicacoes.length = 0;
  procuras.length = 0;
  erroDeGravacao = false;
  vi.clearAllMocks();
  resendFetch.mockReset();
  vi.stubGlobal('fetch', resendFetch);
  vi.stubEnv('RESEND_WEBHOOK_SECRET', secret);
  vi.stubEnv('RESEND_INBOUND_DOMAIN', 'entrada.exemplo.test');
  vi.stubEnv('RESEND_API_KEY', 're_ficticia');
  vi.stubEnv('AREA_MEDICA_AUTOMACOES_PILOTOS', userA);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  bancoFicticio();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('e-mail médico nas duas rotas assinadas', () => {
  it.each([
    { caso: 'hospital com DKIM e DMARC válidos', from: 'contato@hospital.exemplo.test', dkim: 'pass', dmarc: 'pass', habilitado: 'true', grava: true },
    { caso: 'encaminhamento legítimo pelo Gmail com SPF alterado', from: 'doutor@gmail.com', dkim: 'pass', dmarc: 'pass', habilitado: 'true', grava: true },
    { caso: 'From falsificado sem autenticação de domínio', from: 'contato@hospital.exemplo.test', dkim: 'fail', dmarc: 'fail', habilitado: 'true', grava: false },
    { caso: 'piloto restrito a demonstrativos', from: 'contato@hospital.exemplo.test', dkim: 'pass', dmarc: 'pass', habilitado: 'true', grava: false, escopo: 'demonstrativos' },
    { caso: 'chave de publicação desligada', from: 'contato@hospital.exemplo.test', dkim: 'pass', dmarc: 'pass', habilitado: 'false', grava: false },
  ])('preserva o XLSX e decide a gravação sem sessão para $caso', async ({ from, dkim, dmarc, habilitado, grava, escopo }) => {
    vi.stubEnv('APP_ENV', 'production');
    vi.stubEnv('AREA_MEDICA_AUTOMACOES', 'true');
    vi.stubEnv('AREA_MEDICA_DOCUMENTOS_AUTO', habilitado);
    vi.stubEnv('AREA_MEDICA_DOCUMENTOS_ESCOPO', escopo);
    vi.stubEnv('AREA_MEDICA_DOCUMENTOS_PILOTOS', userA);
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Cirurgias realizadas');
    ws.addRow(['Paciente', 'Data da cirurgia', 'Hospital', 'Procedimento', 'ID procedimento', 'Valor previsto (R$)']);
    [2500, 2500, 2000, 1500, 1500].forEach((valor, i) => ws.addRow([
      `Pessoa Fictícia ${i}`, new Date('2025-08-01'), 'Hospital Exemplo', `Procedimento ${i}`, `G-${i}`, valor,
    ]));
    const bytes = Buffer.from(await wb.xlsx.writeBuffer());
    const att = { id: 'xlsx-1', filename: 'cirurgias.xlsx', content_type: 'application/octet-stream' };
    resendFetch.mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      if (url.hostname === 'anexos.exemplo.test') {
        expect(new Headers(init?.headers).has('Authorization')).toBe(false);
        return new Response(Uint8Array.from(bytes));
      }
      if (url.pathname.endsWith('/attachments/xlsx-1')) return Response.json({ ...att, download_url: 'https://anexos.exemplo.test/arquivo' });
      if (url.pathname.endsWith('/attachments')) return Response.json({ data: [att] });
      return Response.json({ text: 'São 5 procedimentos no total de R$ 10.000,00', html: null, attachments: [],
        from, received_for: [alias('medico', userA)], authentication: { dkim, dmarc, spf: 'fail' } });
    });
    expect((await proc2pay(delivery(alias('medico', userA)))).status).toBe(200);
    expect(arquivos.size).toBe(0);
    await executarAutomacoesAgendadas();
    expect(arquivos.size).toBe(1);
    expect([...arquivos.values()][0]).toEqual(bytes);
    expect(aplicacoes).toHaveLength(grava ? 1 : 0);
    if (!grava) {
      expect([...entradas.values()][0]).toMatchObject({ processar_em: null, leitura: { motivo: expect.any(String) } });
      return;
    }
    const [aplicacao] = aplicacoes;
    expect(aplicacao).toMatchObject({ p_user_id: userA, p_leitura: { tipo: 'cirurgias' } });
    const linhas = aplicacao!.p_linhas as Row[];
    expect(linhas.map((l) => l.previsto)).toEqual([2500, 2500, 2000, 1500, 1500]);
    expect(linhas.reduce((n, l) => n + Number(l.previsto), 0)).toBe(10_000);
    expect((await comprador(delivery(alias('medico', userA)))).status).toBe(200);
    await executarAutomacoesAgendadas();
    expect(aplicacoes).toHaveLength(1);
  });

  it.each([
    { spf: 'fail', dkim: 'pass', dmarc: 'pass', verificado: true },
    { spf: 'pass', dkim: 'pass', dmarc: 'pass', verificado: true },
    { spf: 'pass', dkim: 'fail', dmarc: 'pass', verificado: false },
    { spf: 'fail', dkim: 'pass', dmarc: 'gray', verificado: false },
  ])('atribui encaminhamento com SPF $spf, DKIM $dkim e DMARC $dmarc', async ({ spf, dkim, dmarc, verificado }) => {
    const pessoal = 'piloto@example.test';
    const destino = alias('medico', userA);
    const remetente = 'contato@hospital.exemplo.test';
    resendFetch.mockResolvedValue(Response.json({ text: 'Teste', html: null, from: remetente, to: [pessoal],
      received_for: [destino], authentication: { spf, dkim, dmarc } }));
    const r = await comprador(delivery(pessoal, hospital, emailId, [destino]));
    expect(await r.json()).toMatchObject({ area_medica: true });
    expect([...entradas.values()]).toMatchObject([{ user_id: userA, remetente_verificado: verificado ? remetente : null }]);
  });

  it('encaminha corpo com quantidades e totais para conferência, sem criar linhas', async () => {
    vi.stubEnv('APP_ENV', 'production');
    vi.stubEnv('AREA_MEDICA_AUTOMACOES', 'true');
    resendFetch.mockImplementation(async (input) => String(input).endsWith('/attachments')
      ? Response.json({ data: [] })
      : Response.json({ text: 'São 5 procedimentos no total de R$ 10.000,00', html: null }));
    expect((await comprador(delivery(alias('medico', userA)))).status).toBe(200);
    await executarAutomacoesAgendadas();
    expect(aplicacoes).toHaveLength(0);
    expect([...entradas.values()][0]).toMatchObject({ processar_em: null, leitura: { tipo: 'desconhecido', linhas: [], motivo: expect.stringContaining('totais') } });
  });

  it('preserva um XLSX inválido e reprocessa os bytes arquivados sem baixar novamente', async () => {
    vi.stubEnv('APP_ENV', 'production');
    vi.stubEnv('AREA_MEDICA_AUTOMACOES', 'true');
    const att = { id: 'xlsx-invalido', filename: 'invalido.xlsx', content_type: 'application/octet-stream' };
    const bytes = 'um arquivo que não é um XLSX';
    resendFetch.mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/arquivo')) return new Response(bytes);
      if (url.endsWith('/attachments/xlsx-invalido')) return Response.json({ ...att, download_url: 'https://anexos.exemplo.test/arquivo' });
      if (url.endsWith('/attachments')) return Response.json({ data: [att] });
      return Response.json({ text: 'Cinco procedimentos.', html: null });
    });
    expect((await comprador(delivery(alias('medico', userA)))).status).toBe(200);
    await executarAutomacoesAgendadas();
    const [entrada] = [...entradas.values()];
    expect(entrada).toMatchObject({ processar_em: null, leitura: { linhas: [], motivo: expect.stringContaining('original') } });
    expect([...arquivos.values()][0]?.toString()).toBe(bytes);
    entrada!.processar_em = new Date(0).toISOString();
    resendFetch.mockClear();
    resendFetch.mockRejectedValue(new Error('Resend indisponível'));
    await executarAutomacoesAgendadas();
    expect(resendFetch).not.toHaveBeenCalled();
    expect(entrada).toMatchObject({ processar_em: null, leitura: { linhas: [] } });
    expect(arquivos.size).toBe(1);
    expect(aplicacoes).toHaveLength(0);
  });
  it('registra a entrada uma vez para o mesmo evento e mantém os donos separados', async () => {
    resendFetch.mockImplementation(async () => Response.json({ text: 'Repasse fictício R$ 123,45', html: null }));
    const medicoA = alias('medico', userA);
    const [r1, r2] = await Promise.all([comprador(delivery(medicoA)), proc2pay(delivery(medicoA))]);
    expect([r1.status, r2.status]).toEqual([200, 200]);
    expect(entradas.size).toBe(1);
    expect(await (await comprador(delivery(medicoA))).json()).toMatchObject({ deduped: true });
    const r3 = await comprador(delivery(alias('medico', userB)));
    expect(r3.status).toBe(200);
    expect([...entradas.values()].map((row) => row.user_id)).toEqual([userA, userB]);
    expect(procuras.filter((url) => url.pathname.endsWith('medico_hospitais')).every((url) => url.searchParams.has('user_id'))).toBe(true);
    expect(cotacoes.size + processos.size).toBe(0);
  });

  it('mantém a confirmação do Gmail fora dos demonstrativos, com o link extraído do HTML', async () => {
    const link = 'https://mail-settings.google.com/mail/teste-ficticio';
    const html = '<a href="' + link + '">Confirmar</a><p>Código de confirmação: 123456789</p>';
    resendFetch.mockResolvedValueOnce(Response.json({ text: null, html, from: 'forwarding-noreply@google.com',
      to: [alias('medico', userA)], authentication: { dkim: 'pass', dmarc: 'pass' } }));
    const r = await comprador(delivery(alias('medico', userA), 'Gmail <forwarding-noreply@google.com>'));
    expect(await r.json()).toMatchObject({ gmail_confirmation: true });
    const [row] = [...entradas.values()];
    expect(row).toMatchObject({ user_id: userA, tratado_em: expect.any(String) });
    expect(lerConfirmacaoGmail(String(row?.texto))).toEqual({ codigo: '123456789', link });
  });

  it('recupera a autenticação de uma entrada aberta recebida durante rollback', async () => {
    vi.stubEnv('APP_ENV', 'production');
    vi.stubEnv('AREA_MEDICA_AUTOMACOES', 'true');
    const legado = { id: 'legado', user_id: userA, canal: 'email', origem_id: emailId, texto: 'E-mail legado', tentativas: 0, processar_em: null };
    entradas.set('legado', legado);
    resendFetch.mockImplementation(async (input) => String(input).endsWith('/attachments') ? Response.json({ data: [] })
      : Response.json({ text: 'legado', html: null, from: 'doutor@gmail.com',
        received_for: [alias('medico', userA)], authentication: { dkim: 'pass', dmarc: 'pass', spf: 'fail' } }));
    await executarAutomacoesAgendadas();
    expect(legado).toMatchObject({ autenticacao_consultada: true, remetente_verificado: 'doutor@gmail.com', processar_em: null, leitura: { linhas: [] } });
  });

  it('propaga falha de gravação, permitindo uma nova entrega', async () => {
    resendFetch.mockImplementation(async () => Response.json({ text: 'Entrada fictícia', html: null }));
    erroDeGravacao = true;
    expect((await comprador(delivery(alias('medico', userA)))).status).toBe(500);
    expect(entradas.size).toBe(0);
    erroDeGravacao = false;
    expect((await comprador(delivery(alias('medico', userA)))).status).toBe(200);
    expect(entradas.size).toBe(1);
  });
});

describe('falha de recuperação nos consumidores do Resend', () => {
  it.each([
    ['médico via Comprador', comprador, alias('medico', userA), hospital],
    ['médico via Proc2Pay', proc2pay, alias('medico', userA), 'forwarding-noreply@google.com'],
    ['Comprador', comprador, 'cotacoes-ficticio@entrada.exemplo.test', hospital],
    ['Comprador Gmail', comprador, 'cotacoes-ficticio@entrada.exemplo.test', 'forwarding-noreply@google.com'],
    ['Proc2Pay', proc2pay, alias('proc2pay', userA), hospital],
  ] as const)('%s responde 502 sem gravar, analisar ou abrir processo', async (_nome, handler, to, from) => {
    resendFetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
    const r = await handler(delivery(to, from));
    expect(r.status).toBe(502);
    expect(await r.json()).toEqual({ error: 'content_fetch_failed' });
    expect(dbFetch.mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true);
    expect(analyzeComprador).not.toHaveBeenCalled();
    expect(structureRequisicaoFromText).not.toHaveBeenCalled();
  });

  it('trata duas entregas concorrentes sem criar segunda cotação ou segundo processo', async () => {
    resendFetch.mockImplementation(async () => Response.json({ text: 'Requisição fictícia', html: null }));
    vi.mocked(analyzeComprador).mockRejectedValue(new Error('sem análise externa no teste'));
    vi.mocked(structureRequisicaoFromText).mockResolvedValue({ titulo: 'Processo teste', requisicao: { descricao: 'Teste' } } as Awaited<ReturnType<typeof structureRequisicaoFromText>>);
    for (const [handler, to] of [[comprador, 'cotacoes-ficticio@entrada.exemplo.test'], [proc2pay, alias('proc2pay', userA)]] as const) {
      const responses = await Promise.all([handler(delivery(to)), handler(delivery(to))]);
      expect(responses.map((r) => r.status)).toEqual([200, 200]);
      const bodies = await Promise.all(responses.map((r) => r.json()));
      expect(bodies.filter((body) => body.deduped)).toHaveLength(1);
    }
    expect(cotacoes.size).toBe(1);
    expect(processos.size).toBe(1);
  });
});
