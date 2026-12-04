import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';

const mocks = vi.hoisted(() => ({
  medicoOuErro: vi.fn(),
  reiniciarDados: vi.fn(),
  recordAuditLog: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/lib/medico/acesso-servidor', () => ({ medicoOuErro: mocks.medicoOuErro }));
vi.mock('@/lib/medico/dados', () => ({ reiniciarDados: mocks.reiniciarDados }));
vi.mock('@/lib/observability/audit-log', () => ({ recordAuditLog: mocks.recordAuditLog }));

const OPERACAO = '75baa2e5-e35b-46ea-83a9-e77c74e1a055';

function request(body: unknown) {
  return new Request('http://localhost/api/medico/dados/reiniciar', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

describe('POST /api/medico/dados/reiniciar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.medicoOuErro.mockResolvedValue({ id: 'medico-1', email: 'medico@example.com' });
  });

  it('rejeita usuário não autenticado antes de tocar nos dados', async () => {
    mocks.medicoOuErro.mockResolvedValue(
      NextResponse.json({ error: 'unauthorized' }, { status: 401 }),
    );
    const { POST } = await import('@/app/api/medico/dados/reiniciar/route');
    const response = await POST(
      request({ operacao_id: OPERACAO, confirmacao: 'REINICIAR', ciente: true }),
    );
    expect(response.status).toBe(401);
    expect(mocks.reiniciarDados).not.toHaveBeenCalled();
  });

  it.each([
    { operacao_id: OPERACAO, confirmacao: 'reiniciar', ciente: true },
    { operacao_id: OPERACAO, confirmacao: 'REINICIAR', ciente: false },
    { operacao_id: 'medico-de-outro-usuario', confirmacao: 'REINICIAR', ciente: true },
  ])('rejeita confirmação inválida %#', async (body) => {
    const { POST } = await import('@/app/api/medico/dados/reiniciar/route');
    const response = await POST(request(body));
    expect(response.status).toBe(400);
    expect(mocks.reiniciarDados).not.toHaveBeenCalled();
  });

  it('usa somente o médico autenticado e registra as contagens', async () => {
    mocks.reiniciarDados.mockResolvedValue({
      operacao_id: OPERACAO,
      contagens: { procedimentos: 4, documentos: 2 },
    });
    const { POST } = await import('@/app/api/medico/dados/reiniciar/route');
    const response = await POST(
      request({ operacao_id: OPERACAO, confirmacao: 'REINICIAR', ciente: true }),
    );
    expect(response.status).toBe(200);
    expect(mocks.reiniciarDados).toHaveBeenCalledWith('medico-1', OPERACAO);
    expect(mocks.recordAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: 'medico-1',
        resourceId: OPERACAO,
        metadata: { resultado: 'sucesso', contagens: { procedimentos: 4, documentos: 2 } },
      }),
    );
  });

  it('responde conflito para execução simultânea', async () => {
    mocks.reiniciarDados.mockRejectedValue(new Error('reinicializacao_em_andamento'));
    const { POST } = await import('@/app/api/medico/dados/reiniciar/route');
    const response = await POST(
      request({ operacao_id: OPERACAO, confirmacao: 'REINICIAR', ciente: true }),
    );
    expect(response.status).toBe(409);
    expect((await response.json()).error).toBe('reset_in_progress');
  });

  it('não anuncia sucesso quando o backup ou Storage falham', async () => {
    mocks.reiniciarDados.mockRejectedValue(new Error('limpeza_storage_falhou'));
    const { POST } = await import('@/app/api/medico/dados/reiniciar/route');
    const response = await POST(
      request({ operacao_id: OPERACAO, confirmacao: 'REINICIAR', ciente: true }),
    );
    expect(response.status).toBe(500);
    expect((await response.json()).error).toBe('reset_failed');
    expect(mocks.recordAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: { resultado: 'erro', codigo: 'falha' } }),
    );
  });

  it('não anuncia sucesso se uma parte do backup foi corrompida', async () => {
    mocks.reiniciarDados.mockRejectedValue(new Error('backup_parte_corrompida'));
    const { POST } = await import('@/app/api/medico/dados/reiniciar/route');
    const response = await POST(
      request({ operacao_id: OPERACAO, confirmacao: 'REINICIAR', ciente: true }),
    );
    expect(response.status).toBe(500);
    expect((await response.json()).error).toBe('reset_failed');
    expect(mocks.recordAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: { resultado: 'erro', codigo: 'falha' },
      }),
    );
  });
});
