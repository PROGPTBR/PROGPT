// Confirmação de encaminhamento do Gmail (Área Médica). PURO.
//
// Para encaminhar os e-mails dos hospitais para o endereço de entrada do
// médico, o Gmail manda antes um e-mail de forwarding-noreply@google.com com
// um código (e um link) que precisa ser digitado nas configurações dele. Esse
// e-mail chega no nosso endereço, então o código aparece na tela de
// Integrações para o médico copiar.

export const REMETENTE_CONFIRMACAO_GMAIL = 'forwarding-noreply@google.com';

export function ehConfirmacaoDoGmail(remetente: string | null | undefined): boolean {
  const valor = remetente?.trim() ?? '';
  const email = /<([^<>]+)>$/.exec(valor)?.[1] ?? valor;
  return email.trim().toLowerCase() === REMETENTE_CONFIRMACAO_GMAIL;
}

export type ConfirmacaoGmail = { codigo: string | null; link: string | null };

/** Tira o código e o link de confirmação do texto do e-mail do Gmail (em português ou inglês). */
export function lerConfirmacaoGmail(texto: string): ConfirmacaoGmail {
  const codigo =
    /(?:c[oó]digo de confirma[cç][aã]o|confirmation code)\s*:?\s*(\d{6,12})/i.exec(texto)?.[1] ??
    /\b(\d{9})\b/.exec(texto)?.[1] ??
    null;
  const link = /https:\/\/mail(?:-settings)?\.google\.com\/mail\/[^\s"'<>)]+/i.exec(texto)?.[0] ?? null;
  return { codigo, link };
}

/** O link pode estar só no href da versão HTML. */
export function textoDaConfirmacaoGmail(texto: string, html: string | null): string {
  if (!html || lerConfirmacaoGmail(texto).link) return texto;
  const { link } = lerConfirmacaoGmail(html.replace(/&amp;/gi, '&'));
  return [link, texto].filter(Boolean).join('\n\n');
}

/** Busca do Gmail que pega só os e-mails dos hospitais cadastrados (para o filtro de encaminhamento). */
export function filtroDosHospitais(emails: string[]): string {
  const unicos = [...new Set(emails.map((e) => e.trim().toLowerCase()).filter((e) => e.includes('@')))];
  if (unicos.length === 0) return '';
  return unicos.join(' OR ');
}
