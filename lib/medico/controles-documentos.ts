export function documentosAutomaticosHabilitados(userId: string, piloto: boolean) {
  const escopo = process.env.AREA_MEDICA_DOCUMENTOS_ESCOPO;
  const pilotos = process.env.AREA_MEDICA_DOCUMENTOS_PILOTOS?.split(',').map((id) => id.trim().toLowerCase()).filter(Boolean) ?? [];
  return piloto && process.env.AREA_MEDICA_DOCUMENTOS_AUTO === 'true' && (!escopo || escopo === 'demonstrativos')
    && (!(escopo === 'demonstrativos' || pilotos.length) || pilotos.includes(userId.toLowerCase()));
}

export function recebimentoNotaContadorHabilitado(piloto: boolean) {
  const escopo = process.env.AREA_MEDICA_DOCUMENTOS_ESCOPO;
  return piloto && (!escopo || escopo === 'demonstrativos') && process.env.AREA_MEDICA_RECEBER_NOTA_CONTADOR === 'true';
}

export function validacaoFiscalAutomaticaHabilitada(piloto: boolean) {
  return recebimentoNotaContadorHabilitado(piloto) && process.env.AREA_MEDICA_VALIDAR_NOTA_AUTO === 'true';
}
