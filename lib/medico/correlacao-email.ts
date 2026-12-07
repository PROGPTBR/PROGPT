const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';

export function cabecalhosDeResposta(headers?: Record<string, string> | null, messageId?: string | null) {
  const cabecalhos: Record<string, string> = {};
  for (const [nome, valor] of Object.entries(headers ?? {})) {
    const chave = nome.toLowerCase();
    if (['in-reply-to', 'references', 'message-id'].includes(chave)) cabecalhos[chave] = valor.slice(0, 2000);
  }
  if (messageId && !cabecalhos['message-id']) cabecalhos['message-id'] = messageId.slice(0, 254);
  return cabecalhos;
}

export function referenciasOutbox(assunto: string, cabecalhos?: Record<string, string> | null): string[] {
  const ids = (valor: string, regex: RegExp) => [...new Set([...valor.matchAll(regex)].map((m) => m[1]!.toLowerCase()))];
  const resposta = ids(cabecalhos?.['in-reply-to'] ?? '', new RegExp(`<(${uuid})@2bsupply\\.ia\\.br>`, 'gi'));
  if (resposta.length) return resposta;
  const assuntoIds = ids(assunto, new RegExp(`\\[2B-(${uuid})\\]`, 'gi'));
  const referencias = ids(cabecalhos?.references ?? '', new RegExp(`<(${uuid})@2bsupply\\.ia\\.br>`, 'gi'));
  if (referencias.length && assuntoIds.length && !assuntoIds.every((id) => referencias.includes(id))) return [];
  return assuntoIds.length ? assuntoIds : referencias;
}
