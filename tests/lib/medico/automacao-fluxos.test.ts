import { describe, expect, it } from 'vitest';

import { fluxosDaAutomacao, verificarFluxos } from '@/lib/medico/automacao-fluxos';
import { estadoDeExemplo } from '@/lib/medico/exemplo';
import type { Integracoes } from '@/lib/medico/types';

const HOJE = '2026-11-24';
const INTEGRACOES: Integracoes = { whatsapp: true, email_envio: true, email_entrada: 'medico-abc@inbound.exemplo.com', super_admin: false, btg: true };

describe('fluxos da automação médica', () => {
  it('só marca como operacional o que está configurado', () => {
    const estado = { ...estadoDeExemplo(HOJE), integracoes: INTEGRACOES };
    estado.hospitais = estado.hospitais.map((h) => ({ ...h, exemplo: false }));
    estado.config.medico_email = 'medico@exemplo.com';
    estado.config.whatsapp_numero = '21999999999';
    expect(fluxosDaAutomacao(estado).every((f) => f.operacional)).toBe(true);

    const semEmail = { ...estado, integracoes: { ...INTEGRACOES, email_entrada: null } };
    expect(fluxosDaAutomacao(semEmail).find((f) => f.id === 'emails_hospitais')).toMatchObject({ operacional: false, dependencia: 'Configure o encaminhamento de e-mail.' });
  });

  it('executa verificações seguras e retorna somente contagens', () => {
    const estado = { ...estadoDeExemplo(HOJE), integracoes: INTEGRACOES };
    estado.hospitais = estado.hospitais.map((h) => ({ ...h, exemplo: false }));
    estado.config.medico_email = 'medico@exemplo.com';
    estado.config.whatsapp_numero = '21999999999';
    const atividades = verificarFluxos(estado, HOJE);
    expect(atividades.map((a) => a.automacao)).toContain('Pagamentos pendentes');
    expect(atividades.every((a) => !a.resultado.includes('J.P.'))).toBe(true);
    expect(atividades.every((a) => ['sucesso', 'atencao'].includes(a.status))).toBe(true);
  });
});
