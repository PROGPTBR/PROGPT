import { describe, expect, it } from 'vitest';

import { fluxosDaAutomacao, passosParaAutomatizar, verificarFluxos } from '@/lib/medico/automacao-fluxos';
import { estadoDeExemplo } from '@/lib/medico/exemplo';
import type { Integracoes } from '@/lib/medico/types';

const HOJE = '2026-11-24';
const INTEGRACOES: Integracoes = { whatsapp: true, email_envio: true, email_entrada: 'medico-abc@inbound.exemplo.com', super_admin: false, btg: true, email_recebido: true };

function estadoPronto() {
  const estado = { ...estadoDeExemplo(HOJE), integracoes: INTEGRACOES };
  estado.hospitais = estado.hospitais.map((h) => ({ ...h, exemplo: false, email: h.email || 'faturamento@hospital.com' }));
  estado.config.medico_email = 'medico@exemplo.com';
  estado.config.whatsapp_numero = '21999999999';
  estado.conta = { cnpj: '12345678000190', conectado_em: '2026-11-01T10:00:00Z', erro: '' };
  return estado;
}

describe('fluxos da automação médica', () => {
  it('com tudo configurado, todos funcionam e o passo a passo fica completo', () => {
    const estado = estadoPronto();
    expect(fluxosDaAutomacao(estado).every((f) => f.operacional)).toBe(true);
    expect(passosParaAutomatizar(estado).every((p) => p.feito)).toBe(true);
  });

  it('não trata um número legado de WhatsApp como aviso disponível', () => {
    const estado = estadoPronto();
    estado.config.avisos_email = false;
    estado.config.avisos_whatsapp = true;
    expect(passosParaAutomatizar(estado).find((p) => p.id === 'avisos')).toMatchObject({
      feito: false, falta: expect.stringContaining('por e-mail'),
    });
  });

  it('pendência vira instrução com destino, nunca erro técnico', () => {
    const estado = estadoPronto();
    const semEncaminhar = { ...estado, integracoes: { ...INTEGRACOES, email_recebido: false } };
    expect(fluxosDaAutomacao(semEncaminhar).find((f) => f.id === 'emails_hospitais')).toMatchObject({ operacional: false, destino: 'integracoes' });

    const servidorDesligado = { ...estado, integracoes: { ...INTEGRACOES, email_entrada: null } };
    const passo = passosParaAutomatizar(servidorDesligado).find((p) => p.id === 'email')!;
    expect(passo).toMatchObject({ feito: false, quem: '2b' });

    const semBanco = { ...estado, conta: null, integracoes: { ...INTEGRACOES, btg: false } };
    const banco = fluxosDaAutomacao(semBanco).find((f) => f.id === 'pagamentos_banco')!;
    expect(banco).toMatchObject({ operacional: false, destino: 'banco' });
    expect(banco.dependencia).toMatch(/extrato/);
    expect(passosParaAutomatizar(semBanco).find((p) => p.id === 'banco')).toMatchObject({
      quem: 'voce', falta: expect.stringContaining('OFX ou CSV'),
    });
  });

  it('aponta o hospital sem e-mail pelo nome', () => {
    const estado = estadoPronto();
    estado.hospitais[0] = { ...estado.hospitais[0]!, email: '' };
    const p = passosParaAutomatizar(estado).find((x) => x.id === 'hospitais')!;
    expect(p.feito).toBe(false);
    expect(p.falta).toContain(estado.hospitais[0]!.nome);
  });

  it('executa verificações seguras e retorna somente contagens', () => {
    const atividades = verificarFluxos(estadoPronto(), HOJE);
    expect(atividades.map((a) => a.automacao)).toContain('Pagamentos pendentes');
    expect(atividades.map((a) => a.automacao)).toContain('Pagamentos que caem no banco');
    expect(atividades.every((a) => !a.resultado.includes('J.P.'))).toBe(true);
    expect(atividades.every((a) => ['sucesso', 'atencao'].includes(a.status))).toBe(true);
  });
});
