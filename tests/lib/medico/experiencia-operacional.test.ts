import { describe, expect, it } from 'vitest';
import { competenciaBr } from '@/lib/medico/competencia';
import { estadoDeExemplo } from '@/lib/medico/exemplo';
import { linhaDemonstrativoComEvidencia } from '@/lib/medico/extrair';
import { statusMedico } from '@/lib/medico/status-medico';
import { AUTOMACAO_VAZIA, type EstadoMedico, type EventoFinanceiro } from '@/lib/medico/types';

describe('experiência operacional da Área Médica', () => {
  it('separa dois pacientes no texto e não aceita pagamento, total ou autorização atribuída ao outro', () => {
    const texto = [
      'Paciente: Joana Lima', 'Data do atendimento: 24/11/2026', 'Procedimento: Sutura de menisco',
      'Valor pago: R$ 100,00', 'Valor autorizado: R$ 200,00',
      'Paciente: Luís Sousa', 'Data do atendimento: 25/11/2026', 'Procedimento: Artroscopia',
      'Valor autorizado: R$ 600,00', 'Total: R$ 800,00',
    ].join('\n');
    const linha = { paciente: 'Joana Lima', procedimento: 'Sutura de menisco', data: '24/11/2026', convenio: null, valor: 200 };
    expect(linhaDemonstrativoComEvidencia(linha, texto)).toBe(true);
    for (const valor of [100, 600, 800]) expect(linhaDemonstrativoComEvidencia({ ...linha, valor }, texto)).toBe(false);
    expect(linhaDemonstrativoComEvidencia({ ...linha, procedimento: 'Artroscopia' }, texto)).toBe(false);
    expect(linhaDemonstrativoComEvidencia(linha, '24/11/2026; Joana Lima; Sutura de menisco; R$ 200,00')).toBe(true);
  });

  it('diferencia falha ou incerteza de aceite SMTP e exibe a competência no padrão brasileiro', () => {
    const hoje = '2026-11-24';
    const exemplo = estadoDeExemplo(hoje);
    const base = exemplo.cirurgias.find((c) => c.cobrada_em)!;
    const cirurgia = { ...base, cobrada_em: null, cobrancas: [] };
    const evento: EventoFinanceiro = {
      demonstrativo_id: null, cirurgias_cobranca: [cirurgia.id], acao: 'cobranca_demonstrativo',
      status: 'falhou', enviado_em: null, rodada: 1, suspensa_em: null, retomada_em: null,
    };
    const estado: EstadoMedico = {
      ...exemplo, integracoes: { whatsapp: false, email_envio: false, email_entrada: null, super_admin: false, btg: false },
      automacao: { ...AUTOMACAO_VAZIA, eventos_financeiros: [evento] },
    };
    expect(statusMedico(estado, hoje, cirurgia).rotulo).toBe('Prazo de demonstrativo a conferir');
    estado.hospitais = estado.hospitais.map((h) => h.id === cirurgia.hospital_id
      ? { ...h, prazo_demonstrativo_fonte: 'Contrato fictício' } : h);
    expect(statusMedico(estado, hoje, cirurgia)).toMatchObject({
      rotulo: 'Demonstrativo atrasado', detalhes: [expect.stringContaining('falhou')],
    });
    evento.status = 'revisao';
    expect(statusMedico(estado, hoje, cirurgia).detalhes?.[0]).toContain('incerto');
    evento.status = 'enviado';
    evento.enviado_em = '2026-11-23T15:00:00Z';
    expect(statusMedico(estado, hoje, cirurgia)).toMatchObject({
      rotulo: 'Demonstrativo solicitado', detalhes: [expect.stringContaining('Entrega não confirmada')],
    });
    expect(competenciaBr('2026-11')).toBe('11/2026');
  });
});
