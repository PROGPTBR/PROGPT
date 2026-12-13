import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PDF_NFSE_SINTETICO } from '../../fixtures/medico/faturamento-sintetico';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(), ler: vi.fn(), acesso: vi.fn(),
  agenda: vi.fn(async () => ({ data: { estado: 'ativa' } })),
}));
vi.mock('@/lib/medico/acesso-servidor', () => ({ medicoOuErro: mocks.acesso }));
vi.mock('@/lib/medico/automacao', () => ({ agendadorDaAutomacaoDisponivel: () => true }));
vi.mock('@/lib/medico/documentos', () => ({ lerOriginalRecebido: mocks.ler }));
vi.mock('@/lib/db/supabase', () => ({ getServerSupabase: () => ({
  rpc: mocks.rpc, from: () => ({ select: () => ({ eq: () => ({ maybeSingle: mocks.agenda }) }) }),
}) }));

import { POST } from '@/app/api/medico/entradas/confirmar-nota/route';

const medico = '12345678-1111-4111-8111-123456789abc';
const documento = '12345678-2222-4222-8222-123456789abc';
const entrada = '12345678-3333-4333-8333-123456789abc';
const autorizar_envio = { conferido: true, destinatario: 'hospital@example.test' };
const postar = (dados: object) => POST(new Request('http://localhost/api/medico/entradas/confirmar-nota', {
  method: 'POST', body: JSON.stringify({
    documento_id: documento, entrada_id: entrada, numero: '123', data: '2026-12-09', total: 7000, liquido: null, ...dados,
  }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('AREA_MEDICA_AUTOMACOES_PILOTOS', medico);
  vi.stubEnv('AREA_MEDICA_ENCAMINHAMENTO_MANUAL_AUTO', 'true');
  mocks.acesso.mockResolvedValue({ id: medico });
  mocks.rpc.mockResolvedValue({ data: true });
  mocks.ler.mockResolvedValue({ buf: PDF_NFSE_SINTETICO });
});
afterEach(() => vi.unstubAllEnvs());

describe('conferência manual de nota', () => {
  it('responde 401 ao POST sem sessão antes de acessar documentos ou gravar', async () => {
    mocks.acesso.mockResolvedValue(NextResponse.json({ error: 'unauthorized' }, { status: 401 }));
    const resposta = await POST(new Request('http://localhost/api/medico/entradas/confirmar-nota', {
      method: 'POST', body: '{}',
    }));
    expect(resposta.status).toBe(401);
    expect(mocks.ler).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('registra autorização e hash do original em uma RPC com a identidade da sessão', async () => {
    const resposta = await postar({ autorizar_envio, user_id: documento, p_fonte: 'https://ignorada.example.test' });
    expect(await resposta.json()).toEqual({ ok: true, envio_autorizado: true });
    expect(mocks.ler).toHaveBeenCalledWith(medico, documento);
    expect(mocks.rpc).toHaveBeenCalledWith('vincular_evidencia_nota_medica', expect.objectContaining({
      p_user_id: medico, p_documento: documento, p_destinatario: autorizar_envio.destinatario,
      p_sha256: createHash('sha256').update(PDF_NFSE_SINTETICO).digest('hex'), p_fonte: null, p_fiscal: null,
    }));
  });

  it('recusa autorização sem confirmação ou com a flag desligada e permite somente o vínculo', async () => {
    expect((await postar({ autorizar_envio: { ...autorizar_envio, conferido: false } })).status).toBe(400);
    vi.stubEnv('AREA_MEDICA_ENCAMINHAMENTO_MANUAL_AUTO', 'false');
    expect((await postar({ autorizar_envio })).status).toBe(409);
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(await (await postar({})).json()).toEqual({ ok: true, envio_autorizado: false });
    expect(mocks.rpc).toHaveBeenCalledWith('vincular_evidencia_nota_medica', expect.objectContaining({ p_destinatario: null }));
  });

  it('impede associar um original indisponível à sessão sem chamar a RPC', async () => {
    mocks.ler.mockResolvedValue(null);
    expect((await postar({ user_id: documento })).ok).toBe(false);
    expect(mocks.ler).toHaveBeenCalledWith(medico, documento);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
