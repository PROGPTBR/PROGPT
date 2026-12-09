export const FLAGS_FINANCEIRAS = {
  pedido_nota: 'AREA_MEDICA_PEDIDOS_NOTA_AUTO',
  lembrete_contador: 'AREA_MEDICA_LEMBRETES_CONTADOR_AUTO',
  envio_nota: 'AREA_MEDICA_ENCAMINHAMENTO_FISCAL_AUTO',
  envio_autorizado: 'AREA_MEDICA_ENCAMINHAMENTO_MANUAL_AUTO',
  cobranca_pagamento: 'AREA_MEDICA_COBRANCA_AUTO',
  cobranca_demonstrativo: 'AREA_MEDICA_SOLICITAR_DEMONSTRATIVO_AUTO',
  cobranca_divergencia: 'AREA_MEDICA_QUESTIONAR_DIVERGENCIA_AUTO',
} as const;

export function financeiraHabilitada(acao: keyof typeof FLAGS_FINANCEIRAS) {
  return process.env[FLAGS_FINANCEIRAS[acao]] === 'true';
}
