import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CNPJ_ALFANUMERICO_SINTETICO, CNPJ_INVALIDO_SINTETICO, CNPJ_NUMERICO_SINTETICO } from '../../fixtures/medico/cnpj-sintetico';
import { FLAGS_FINANCEIRAS } from '@/lib/medico/controles-financeiros';

vi.mock('@/lib/medico/relogio-financeiro', () => ({
  agoraFinanceiro: async () => new Date('2026-12-09T15:00:00Z'),
  diaFinanceiro: async () => '2026-12-09',
}));

const mocks = vi.hoisted(() => {
  const sendMail = vi.fn();
  const writes: Record<string, unknown>[] = [];
  const configFiscal = { empresa_nome: 'Empresa fictícia', empresa_cnpj: '', contador_email: 'contador@example.invalid' };
  const hospitalFiscal = { nome: 'Hospital fictício', razao_social: 'Hospital fictício', cnpj: '', email: 'hospital@example.invalid', lembrete_contador_auto: true };
  const demonstrativo = { tipo: 'hospital', itens: [], valor_total: 100, nota_emitida_em: '', contestacao_aberta: false };
  const db = {
    rpc: vi.fn(),
    from: vi.fn((tabela: string) => {
      const query = {
        select: vi.fn(() => query),
        eq: vi.fn(() => query),
        in: vi.fn(() => query),
        lte: vi.fn(() => query),
        limit: vi.fn(async () => ({ data: [] })),
        upsert: vi.fn(async () => ({ error: null })),
        update: vi.fn((dados: Record<string, unknown>) => { writes.push(dados); return query; }),
        maybeSingle: vi.fn(async () => ({ data: tabela === 'medico_config' ? configFiscal : { id: 'outbox', tentativas: 0 } })),
      };
      return query;
    }),
  };
  return { sendMail, writes, db, configFiscal, hospitalFiscal, demonstrativo };
});

vi.mock('nodemailer', () => ({ default: { createTransport: () => ({ sendMail: mocks.sendMail }) } }));
vi.mock('@/lib/db/supabase', () => ({ getServerSupabase: () => mocks.db }));
vi.mock('@/lib/email/client', () => ({ getEmailConfigStatus: () => ({ hasKey: true, from: 'captura@example.invalid', isSandboxFrom: false }) }));
vi.mock('@/lib/medico/integracoes', () => ({ aliasDoMedico: () => 'medico@example.invalid' }));
vi.mock('@/lib/medico/service', () => ({
  RegraMedica: Error,
  carregarEstado: async () => ({ config: { contador_email: 'contador@example.invalid' }, cirurgias: [] }),
  demonstrativoDoUsuario: async () => ({
    d: mocks.demonstrativo,
    hospital: mocks.hospitalFiscal,
  }),
}));

import { enviarPelaFila, pedirNotaHospitalAgora, type AcaoOutbox } from '@/lib/medico/outbox';

const piloto = '12345678-1111-4111-8111-123456789abc';
const outro = '12345678-2222-4222-8222-123456789abc';
const replyTo = 'medico@example.invalid';

afterEach(() => vi.unstubAllEnvs());

describe('envio de pedido de nota via fila', () => {
  beforeEach(() => {
    mocks.demonstrativo.nota_emitida_em = '';
    mocks.demonstrativo.contestacao_aberta = false;
    mocks.configFiscal.empresa_nome = 'Empresa fictícia';
    mocks.configFiscal.empresa_cnpj = CNPJ_NUMERICO_SINTETICO;
    mocks.hospitalFiscal.cnpj = CNPJ_ALFANUMERICO_SINTETICO;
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

  it('mantém a reserva quando o SMTP aceitou mas a confirmação no banco falhou', async () => {
    mocks.sendMail.mockResolvedValue({ messageId: '<outbox@example.invalid>' });
    mocks.db.rpc.mockResolvedValue({ error: { message: 'Falha de gravação simulada' } });
    await expect(pedirNotaHospitalAgora('medico', 'nota')).rejects.toThrow('Confira o histórico');
    expect(mocks.sendMail).toHaveBeenCalledOnce();
    expect(mocks.writes).toEqual([
      expect.objectContaining({ status: 'processando' }),
      { destinatario: 'contador@example.invalid' },
    ]);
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
    vi.stubEnv(FLAGS_FINANCEIRAS[acao], 'true');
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
    vi.stubEnv(FLAGS_FINANCEIRAS.envio_nota, 'true');
    const preparar = async () => {
      vi.stubEnv('AREA_MEDICA_AUTOMACOES_PILOTOS', outro);
      return { para: 'contador@example.invalid', assunto: 'Teste', corpo: 'Teste' };
    };
    expect(await enviarPelaFila(piloto, 'nota', 'envio_nota', 1, replyTo, preparar)).toBe('ignorado');
    expect(mocks.sendMail).not.toHaveBeenCalled();
    expect(mocks.writes.at(-1)).toMatchObject({ status: 'pendente', tentativas: 0 });
  });

  it.each<AcaoOutbox>(['pedido_nota', 'envio_nota', 'lembrete_contador'])(
    'impede %s quando a empresa tem CNPJ legado inválido ou o hospital não tem CNPJ',
    async (acao) => {
      vi.stubEnv('AREA_MEDICA_AUTOMACOES_PILOTOS', piloto);
      vi.stubEnv(FLAGS_FINANCEIRAS[acao], 'true');
      const preparar = vi.fn();
      mocks.configFiscal.empresa_cnpj = CNPJ_INVALIDO_SINTETICO;
      expect(await enviarPelaFila(piloto, 'nota', acao, 1, replyTo, preparar)).toBe('ignorado');
      mocks.configFiscal.empresa_cnpj = CNPJ_NUMERICO_SINTETICO;
      mocks.hospitalFiscal.cnpj = '';
      expect(await enviarPelaFila(piloto, 'nota', acao, 1, replyTo, preparar)).toBe('ignorado');
      expect(preparar).not.toHaveBeenCalled();
      expect(mocks.sendMail).not.toHaveBeenCalled();
      expect(mocks.writes).toEqual([]);
    },
  );

  it.each<AcaoOutbox>(['pedido_nota', 'envio_nota', 'lembrete_contador'])(
    'devolve a reserva de %s se os dados fiscais mudarem antes do SMTP',
    async (acao) => {
      vi.stubEnv('AREA_MEDICA_AUTOMACOES_PILOTOS', piloto);
      vi.stubEnv(FLAGS_FINANCEIRAS[acao], 'true');
      const preparar = async () => {
        mocks.hospitalFiscal.cnpj = CNPJ_INVALIDO_SINTETICO;
        const para = acao === 'envio_nota' ? mocks.hospitalFiscal.email : mocks.configFiscal.contador_email;
        return { para, assunto: 'Teste', corpo: 'Teste' };
      };
      expect(await enviarPelaFila(piloto, 'nota', acao, 1, replyTo, preparar)).toBe('ignorado');
      expect(mocks.writes[0]).toMatchObject({ status: 'processando', tentativas: 1 });
      expect(mocks.writes.at(-1)).toMatchObject({ status: 'pendente', reserva_token: null, tentativas: 0 });
      expect(mocks.sendMail).not.toHaveBeenCalled();
    },
  );

  it.each([{ nota_emitida_em: '2026-12-09' }, { contestacao_aberta: true }])(
    'retém lembrete já reservado quando a nota muda durante a preparação: %j',
    async (mudanca) => {
      vi.stubEnv('AREA_MEDICA_AUTOMACOES_PILOTOS', piloto);
      vi.stubEnv(FLAGS_FINANCEIRAS.lembrete_contador, 'true');
      const preparar = async () => {
        Object.assign(mocks.demonstrativo, mudanca);
        return { para: mocks.configFiscal.contador_email, assunto: 'Teste', corpo: 'Teste' };
      };
      expect(await enviarPelaFila(piloto, 'nota', 'lembrete_contador', 1, replyTo, preparar)).toBe('ignorado');
      expect(mocks.writes.at(-1)).toMatchObject({ status: 'pendente', reserva_token: null, tentativas: 0 });
      expect(mocks.sendMail).not.toHaveBeenCalled();
    },
  );

  it('pedidos e lembretes não habilitam encaminhamentos nem cobranças', async () => {
    vi.stubEnv('AREA_MEDICA_AUTOMACOES_PILOTOS', piloto);
    for (const nome of Object.values(FLAGS_FINANCEIRAS)) vi.stubEnv(nome, 'false');
    vi.stubEnv(FLAGS_FINANCEIRAS.pedido_nota, 'true');
    vi.stubEnv(FLAGS_FINANCEIRAS.lembrete_contador, 'true');
    const preparar = vi.fn(async () => null);
    for (const acao of ['envio_nota', 'cobranca_pagamento', 'cobranca_demonstrativo', 'cobranca_divergencia'] as const) {
      expect(await enviarPelaFila(piloto, 'nota', acao, 1, replyTo, preparar)).toBe('ignorado');
    }
    expect(await enviarPelaFila(piloto, 'nota', 'envio_nota', 1, replyTo, preparar, { autorizado: true })).toBe('ignorado');
    expect(preparar).not.toHaveBeenCalled();
    expect(mocks.sendMail).not.toHaveBeenCalled();
  });
});
