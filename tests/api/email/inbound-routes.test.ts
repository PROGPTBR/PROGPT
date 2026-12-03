import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { POST as comprador } from '@/app/api/assistants/comprador/inbound/route';
import { POST as proc2pay } from '@/app/api/proc2pay/inbound/route';
import { analyzeComprador } from '@/lib/assistants/comprador';
import { structureRequisicaoFromText } from '@/lib/proc2pay/intake';
import { lerConfirmacaoGmail } from '@/lib/medico/gmail';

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

function delivery(to: string, from = hospital, id = emailId) {
  const body = JSON.stringify({
    type: 'email.received',
    data: { email_id: id, to: [to], from, subject: 'Demonstrativo fictício' },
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
    if (tabela === 'medico_hospitais') return Response.json([{ id: 'hospital-' + dono }]);
    if (tabela === 'comprador_settings') return Response.json([{ user_id: userA, auto_draft: false }]);
    if (tabela === 'profiles') return Response.json([{ id: eq('id') }]);
    if (tabela === 'medico_entradas') {
      if (method === 'GET') {
        const row = entradas.get([dono, eq('canal'), eq('origem_id')].join('/'));
        return Response.json(row ? [row] : []);
      }
      if (erroDeGravacao) return Response.json({ code: 'XX000' }, { status: 400 });
      const row = JSON.parse(String(init?.body)) as Row;
      const key = [row.user_id, row.canal, row.origem_id].join('/');
      expect(url.searchParams.get('on_conflict')).toBe('user_id,canal,origem_id');
      expect(new Headers(init?.headers).get('Prefer')).toContain('resolution=ignore-duplicates');
      if (!entradas.has(key)) entradas.set(key, { ...row, id: 'entrada-' + entradas.size });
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
  procuras.length = 0;
  erroDeGravacao = false;
  vi.clearAllMocks();
  resendFetch.mockReset();
  vi.stubGlobal('fetch', resendFetch);
  vi.stubEnv('RESEND_WEBHOOK_SECRET', secret);
  vi.stubEnv('RESEND_INBOUND_DOMAIN', 'entrada.exemplo.test');
  vi.stubEnv('RESEND_API_KEY', 're_ficticia');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  bancoFicticio();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('e-mail médico nas duas rotas assinadas', () => {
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
    resendFetch.mockResolvedValueOnce(Response.json({ text: null, html }));
    const r = await comprador(delivery(alias('medico', userA), 'Gmail <forwarding-noreply@google.com>'));
    expect(await r.json()).toMatchObject({ gmail_confirmation: true });
    const [row] = [...entradas.values()];
    expect(row).toMatchObject({ user_id: userA, tratado_em: expect.any(String) });
    expect(lerConfirmacaoGmail(String(row?.texto))).toEqual({ codigo: '123456789', link });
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
