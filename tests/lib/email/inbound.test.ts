import { afterEach, describe, it, expect, vi } from 'vitest';
import crypto from 'node:crypto';
import ExcelJS from 'exceljs';
import {
  verifyResendSignature,
  generateInboundAlias,
  inboundDomain,
  fetchInboundEmailContent,
  inboundRecordId,
} from '@/lib/email/inbound';

vi.mock('@/lib/observability/api-usage', () => ({ recordApiUsage: vi.fn() }));

const SECRET = 'whsec_' + Buffer.from('super-secret-key-1234567890').toString('base64');

function sign(payload: string, id: string, ts: number): string {
  const key = Buffer.from(SECRET.replace(/^whsec_/, ''), 'base64');
  const sig = crypto.createHmac('sha256', key).update(`${id}.${ts}.${payload}`).digest('base64');
  return `v1,${sig}`;
}

describe('verifyResendSignature', () => {
  const payload = JSON.stringify({ type: 'email.received', data: { email_id: 'e1' } });
  const id = 'msg_123';
  const now = 1_800_000_000;

  it('aceita uma assinatura válida dentro da tolerância', () => {
    const ok = verifyResendSignature({
      payload,
      svixId: id,
      svixTimestamp: String(now),
      svixSignature: sign(payload, id, now),
      secret: SECRET,
      nowSecs: now,
    });
    expect(ok).toBe(true);
  });

  it('rejeita payload adulterado', () => {
    const ok = verifyResendSignature({
      payload: payload + 'x',
      svixId: id,
      svixTimestamp: String(now),
      svixSignature: sign(payload, id, now),
      secret: SECRET,
      nowSecs: now,
    });
    expect(ok).toBe(false);
  });

  it('rejeita timestamp fora da tolerância (replay)', () => {
    const ok = verifyResendSignature({
      payload,
      svixId: id,
      svixTimestamp: String(now),
      svixSignature: sign(payload, id, now),
      secret: SECRET,
      nowSecs: now + 10_000,
    });
    expect(ok).toBe(false);
  });

  it('rejeita quando faltam headers', () => {
    expect(
      verifyResendSignature({
        payload,
        svixId: null,
        svixTimestamp: String(now),
        svixSignature: sign(payload, id, now),
        secret: SECRET,
        nowSecs: now,
      }),
    ).toBe(false);
  });

  it('rejeita secret errado', () => {
    const ok = verifyResendSignature({
      payload,
      svixId: id,
      svixTimestamp: String(now),
      svixSignature: sign(payload, id, now),
      secret: 'whsec_' + Buffer.from('outra-chave').toString('base64'),
      nowSecs: now,
    });
    expect(ok).toBe(false);
  });
});

describe('generateInboundAlias', () => {
  it('gera no formato cotacoes-<hex>@dominio', () => {
    const alias = generateInboundAlias('inbound.2bsupply.com.br');
    expect(alias).toMatch(/^cotacoes-[0-9a-f]{10}@inbound\.2bsupply\.com\.br$/);
  });

  it('dois aliases são diferentes', () => {
    expect(generateInboundAlias('x.com')).not.toBe(generateInboundAlias('x.com'));
  });
});

describe('inboundDomain', () => {
  it('retorna null quando o env não está setado', () => {
    const prev = process.env.RESEND_INBOUND_DOMAIN;
    delete process.env.RESEND_INBOUND_DOMAIN;
    expect(inboundDomain()).toBeNull();
    if (prev !== undefined) process.env.RESEND_INBOUND_DOMAIN = prev;
  });
});

describe('recuperação de e-mails recebidos', () => {
  const api = 'https://api.resend.com/emails/receiving/email-ficticio';
  const pdf = { id: 'anexo-1', filename: 'demonstrativo.pdf', content_type: 'application/pdf' };
  const downloadUrl = 'https://cdn.resend.app/anexo-ficticio?signature=ficticia';
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  function mockFetch(...responses: Response[]) {
    vi.stubEnv('RESEND_API_KEY', 're_ficticia');
    const fetch = vi.fn();
    for (const response of responses) fetch.mockResolvedValueOnce(response);
    vi.stubGlobal('fetch', fetch);
    return fetch;
  }

  it('usa o endpoint de recebimento e prefere texto simples a HTML', async () => {
    const fetch = mockFetch(Response.json({ text: '  Conteúdo fictício  ', html: '<p>Outra versão</p>' }));
    await expect(fetchInboundEmailContent('email-ficticio')).resolves.toMatchObject({ text: 'Conteúdo fictício' });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(api, expect.objectContaining({ headers: { Authorization: 'Bearer re_ficticia' } }));
  });

  it('converte HTML e lê o demonstrativo XLSX por URL assinada sem chave de API', async () => {
    const planilha = new ExcelJS.Workbook();
    planilha.addWorksheet('Repasses').addRow(['Procedimento fictício', 123.45]);
    const bytes = await planilha.xlsx.writeBuffer();
    const anexo = { id: 'anexo-1', filename: 'repasses.xlsx', content_type: 'application/octet-stream' };
    const fetch = mockFetch(
      Response.json({ text: null, html: '<p>Repasse<br>Fictício &amp; teste</p>', attachments: [anexo] }),
      Response.json({ ...anexo, download_url: downloadUrl }),
      new Response(new Uint8Array(bytes)),
    );
    const { text } = await fetchInboundEmailContent('email-ficticio', { attachments: [anexo] });
    expect(text).toContain('Repasse\nFictício & teste');
    expect(text).toContain('--- repasses.xlsx ---');
    expect(text).toContain('Procedimento fictício');
    expect(fetch).toHaveBeenNthCalledWith(2, api + '/attachments/anexo-1', expect.anything());
    expect(fetch).toHaveBeenNthCalledWith(3, downloadUrl, { signal: expect.any(AbortSignal) });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it.each([401, 404, 429, 503])('diferencia falha HTTP %s de corpo vazio', async (status) => {
    mockFetch(new Response(null, { status }));
    await expect(fetchInboundEmailContent('email-ficticio')).rejects.toThrow('corpo do e-mail: HTTP ' + status);
  });

  it('diferencia JSON inválido de e-mail comprovadamente vazio', async () => {
    mockFetch(Response.json({ id: 'payload-incompleto' }), Response.json({ text: null, html: null }));
    await expect(fetchInboundEmailContent('email-ficticio')).rejects.toThrow('resposta inválida');
    await expect(fetchInboundEmailContent('email-ficticio')).resolves.toEqual({ text: '', html: null });
  });

  it('propaga falhas nos metadados e no download mesmo com corpo disponível', async () => {
    mockFetch(
      Response.json({ text: 'Corpo disponível', html: null, attachments: [pdf] }),
      new Response(null, { status: 404 }),
      Response.json({ text: 'Corpo disponível', html: null, attachments: [pdf] }),
      Response.json({ download_url: downloadUrl }),
      new Response(null, { status: 403 }),
    );
    await expect(fetchInboundEmailContent('email-ficticio')).rejects.toThrow('metadados do anexo: HTTP 404');
    await expect(fetchInboundEmailContent('email-ficticio')).rejects.toThrow('download do anexo: HTTP 403');
  });

  it('para Equalizador e Proc2Pay, respeita a lista atual mesmo quando está vazia', async () => {
    const fetch = mockFetch(Response.json({ text: 'Corpo preservado', html: null, attachments: [] }));
    await expect(fetchInboundEmailContent('email-ficticio', { attachments: [pdf] })).resolves.toEqual({
      text: 'Corpo preservado', html: null,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('dá a mesma chave à reentrega e isola módulos e contas', () => {
    const id = inboundRecordId('comprador', 'conta-a', 'email-ficticio');
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(inboundRecordId('comprador', 'conta-a', 'email-ficticio')).toBe(id);
    expect(inboundRecordId('comprador', 'conta-b', 'email-ficticio')).not.toBe(id);
    expect(inboundRecordId('proc2pay', 'conta-a', 'email-ficticio')).not.toBe(id);
  });
});
