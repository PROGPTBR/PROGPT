import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const sendMail = vi.fn();
  const writes: Record<string, unknown>[] = [];
  const db = {
    rpc: vi.fn(),
    from: vi.fn(() => {
      const query = {
        select: vi.fn(() => query),
        eq: vi.fn(() => query),
        in: vi.fn(() => query),
        lte: vi.fn(() => query),
        limit: vi.fn(async () => ({ data: [] })),
        upsert: vi.fn(async () => ({ error: null })),
        update: vi.fn((dados: Record<string, unknown>) => { writes.push(dados); return query; }),
        maybeSingle: vi.fn(async () => ({ data: { id: 'outbox', tentativas: 0 } })),
      };
      return query;
    }),
  };
  return { sendMail, writes, db };
});

vi.mock('nodemailer', () => ({ default: { createTransport: () => ({ sendMail: mocks.sendMail }) } }));
vi.mock('@/lib/db/supabase', () => ({ getServerSupabase: () => mocks.db }));
vi.mock('@/lib/email/client', () => ({ getEmailConfigStatus: () => ({ hasKey: true, from: 'captura@example.invalid', isSandboxFrom: false }) }));
vi.mock('@/lib/medico/integracoes', () => ({ aliasDoMedico: () => 'medico@example.invalid' }));
vi.mock('@/lib/medico/service', () => ({
  RegraMedica: Error,
  carregarEstado: async () => ({ config: { contador_email: 'contador@example.invalid' } }),
  demonstrativoDoUsuario: async () => ({
    d: { tipo: 'hospital', itens: [], valor_total: 100 },
    hospital: { nome: 'Hospital fictício' },
  }),
}));

import { enviarPelaFila, pedirNotaHospitalAgora, type AcaoOutbox } from '@/lib/medico/outbox';

const piloto = '12345678-1111-4111-8111-123456789abc';
const outro = '12345678-2222-4222-8222-123456789abc';
const replyTo = 'medico@example.invalid';

afterEach(() => vi.unstubAllEnvs());

describe('envio de pedido de nota via fila', () => {
  beforeEach(() => {
    mocks.writes.length = 0;
    mocks.sendMail.mockReset();
    mocks.db.rpc.mockReset().mockResolvedValue({ data: false });
  });

  it('usa o Reply-To do médico e confirma a etapa apenas após aceitação do SMTP simulado', async () => {
    mocks.sendMail.mockResolvedValue({ messageId: '<outbox@example.invalid>' });
    mocks.db.rpc.mockResolvedValue({ data: true });
    await pedirNotaHospitalAgora('medico', 'nota');
    expect(mocks.sendMail).toHaveBeenCalledWith(expect.objectContaining({
      to: 'contador@example.invalid', replyTo: 'medico@example.invalid', subject: expect.stringContaining('[2B-outbox]'),
    }));
    expect(mocks.db.rpc).toHaveBeenCalledWith('confirmar_pedido_nota_medico', {
      p_user_id: 'medico', p_id: 'outbox', p_provedor_id: '<outbox@example.invalid>',
    });
  });

  it.each([[451, 'pendente'], [550, 'falhou'], [undefined, 'revisao']])(
    'trata a resposta SMTP %s como %s sem gravar envio confirmado',
    async (responseCode, status) => {
      mocks.sendMail.mockRejectedValue(Object.assign(new Error('SMTP simulado'), { responseCode }));
      await expect(pedirNotaHospitalAgora('medico', 'nota')).rejects.toThrow();
      expect(mocks.writes).toEqual([
        expect.objectContaining({ status: 'processando' }),
        { destinatario: 'contador@example.invalid' },
        expect.objectContaining({ status }),
      ]);
      expect(mocks.db.rpc).not.toHaveBeenCalled();
    },
  );

  it.each<AcaoOutbox>(['pedido_nota', 'envio_nota', 'lembrete_contador', 'cobranca_pagamento',
    'cobranca_demonstrativo', 'cobranca_divergencia'])('restringe a criação de %s à lista', async (acao) => {
    vi.stubEnv('AREA_MEDICA_AUTOMACOES_PILOTOS', '');
    vi.stubEnv('AREA_MEDICA_FATURAMENTO_AUTO', 'true');
    vi.stubEnv('AREA_MEDICA_COBRANCA_AUTO', 'true');
    const preparar = vi.fn(async () => null);
    expect(await enviarPelaFila(piloto, 'nota', acao, 1, replyTo, preparar)).toBe('ignorado');
    vi.stubEnv('AREA_MEDICA_AUTOMACOES_PILOTOS', piloto);
    expect(await enviarPelaFila(outro, 'nota', acao, 1, replyTo, preparar)).toBe('ignorado');
    expect(preparar).not.toHaveBeenCalled();
    expect(mocks.writes).toEqual([]);
    await enviarPelaFila(piloto, 'nota', acao, 1, replyTo, preparar);
    expect(preparar).toHaveBeenCalledOnce();
  });

  it('não entrega ao SMTP quando a autorização é retirada durante a preparação', async () => {
    vi.stubEnv('AREA_MEDICA_AUTOMACOES_PILOTOS', piloto);
    vi.stubEnv('AREA_MEDICA_FATURAMENTO_AUTO', 'true');
    const preparar = async () => {
      vi.stubEnv('AREA_MEDICA_AUTOMACOES_PILOTOS', outro);
      return { para: 'contador@example.invalid', assunto: 'Teste', corpo: 'Teste' };
    };
    expect(await enviarPelaFila(piloto, 'nota', 'envio_nota', 1, replyTo, preparar)).toBe('ignorado');
    expect(mocks.sendMail).not.toHaveBeenCalled();
    expect(mocks.writes.at(-1)).toMatchObject({ status: 'pendente', tentativas: 0 });
  });
});
