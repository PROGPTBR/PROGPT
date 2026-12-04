import type { fetchInboundEmailEnvelope } from '@/lib/email/inbound';
import { aliasDoMedico } from './integracoes';

type Envelope = Pick<Awaited<ReturnType<typeof fetchInboundEmailEnvelope>>, 'from' | 'to' | 'receivedFor' | 'authentication'>;

/** A API do Resend fornece o From canônico e o resultado de autenticação
 * calculado no recebimento. Cabeçalhos encaminhados e Return-Path são ignorados. */
export function remetenteAutenticado(userId: string, email: Envelope): string | null {
  const alias = aliasDoMedico(userId);
  const destinatarios = email.receivedFor?.length ? email.receivedFor : email.to;
  if (!alias || !destinatarios?.some((d) => d.trim().toLowerCase() === alias.toLowerCase())) return null;
  const status = email.authentication;
  // DKIM pode sobreviver ao encaminhamento mesmo quando o SPF falha. Exigir
  // DMARC e DKIM evita aceitar apenas o domínio do servidor encaminhador.
  if (status?.dmarc !== 'pass' || status.dkim !== 'pass') return null;
  const valor = email.from?.trim().toLowerCase() ?? '';
  const from = /^(?:"[^"\r\n]*"|[^",<>\r\n]*)\s*<([^<>]+)>$/.exec(valor)?.[1]?.trim() ?? valor;
  return from.length <= 254 && /^[^\s<>,;@"()]+@[^\s<>,;@"()]+\.[^\s<>,;@"()]+$/.test(from) ? from : null;
}
