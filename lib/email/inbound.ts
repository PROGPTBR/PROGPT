import crypto from 'node:crypto';
import { z } from 'zod';

// Resend Inbound — verificação de assinatura (Svix) + busca de corpo/anexos.
//
// O webhook do Resend (`email.received`) traz só metadados; corpo e anexos são
// buscados depois via API. A verificação usa o padrão Svix (headers
// svix-id/svix-timestamp/svix-signature + RESEND_WEBHOOK_SECRET `whsec_…`).

/** Domínio de inbound configurado (ex.: "abc123.resend.app" ou um custom). */
export function inboundDomain(): string | null {
  return process.env.RESEND_INBOUND_DOMAIN?.trim() || null;
}

/** Alias dedicado por usuário (mapeia o e-mail recebido → usuário). */
export function generateInboundAlias(domain: string): string {
  const token = crypto.randomBytes(5).toString('hex'); // 10 hex chars
  return `cotacoes-${token}@${domain}`;
}

function timingSafeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/**
 * Verifica a assinatura Svix de um webhook do Resend. Retorna true só se a
 * assinatura confere e o timestamp está dentro da tolerância (anti-replay).
 */
export function verifyResendSignature(opts: {
  payload: string;
  svixId: string | null;
  svixTimestamp: string | null;
  svixSignature: string | null;
  secret: string;
  toleranceSecs?: number;
  nowSecs?: number;
}): boolean {
  const { payload, svixId, svixTimestamp, svixSignature, secret } = opts;
  if (!svixId || !svixTimestamp || !svixSignature || !secret) return false;

  const ts = Number(svixTimestamp);
  if (!Number.isFinite(ts)) return false;
  const now = opts.nowSecs ?? Math.floor(Date.now() / 1000);
  const tol = opts.toleranceSecs ?? 300;
  if (Math.abs(now - ts) > tol) return false;

  let secretBytes: Buffer;
  try {
    secretBytes = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  } catch {
    return false;
  }

  const signedContent = `${svixId}.${svixTimestamp}.${payload}`;
  const expected = crypto
    .createHmac('sha256', secretBytes)
    .update(signedContent)
    .digest('base64');

  // svix-signature pode trazer várias "v1,<sig>" separadas por espaço.
  const provided = svixSignature
    .split(' ')
    .map((part) => part.split(',')[1])
    .filter((s): s is string => !!s);

  return provided.some((sig) => timingSafeEqual(sig, expected));
}

function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export class InboundContentError extends Error {}

/** Mesma chave primária em entregas concorrentes, com escopo de módulo e usuário. */
export function inboundRecordId(module: 'comprador' | 'proc2pay', userId: string, emailId: string): string {
  const bytes = crypto.createHash('sha256').update(JSON.stringify([module, userId, emailId])).digest();
  bytes[6] = (bytes[6]! & 0x0f) | 0x80; // UUID v8
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString('hex');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

const AttachmentSchema = z.object({
  id: z.string().min(1),
  filename: z.string().nullish(),
  content_type: z.string().nullish(),
  content_disposition: z.string().nullish(),
});
const ReceivedEmailSchema = z.object({
  text: z.string().nullable(),
  html: z.string().nullable(),
  attachments: z.array(AttachmentSchema).optional(),
  from: z.string().nullish(),
  to: z.array(z.string()).nullish(),
  received_for: z.array(z.string()).nullish(),
  headers: z.record(z.string(), z.string()).nullish(),
  message_id: z.string().nullish(),
  authentication: z.object({
    dmarc: z.string().nullish(),
    dkim: z.string().nullish(),
    spf: z.string().nullish(),
  }).nullish(),
});
const AttachmentDownloadSchema = z.object({
  download_url: z.string().startsWith('https://').url(),
  filename: z.string().nullish(),
  content_type: z.string().nullish(),
});
const AttachmentListSchema = z.object({ data: z.array(AttachmentSchema), has_more: z.boolean().optional() });
export type InboundAttachmentMeta = z.infer<typeof AttachmentSchema>;

export async function listarAnexosRecebidos(emailId: string) {
  return resendJson(`${encodeURIComponent(emailId)}/attachments`, 'lista de anexos', AttachmentListSchema);
}

export class AnexoGrande extends Error {}

export async function baixarAnexoRecebido(emailId: string, att: InboundAttachmentMeta, limite: number) {
  const meta = await resendJson(`${encodeURIComponent(emailId)}/attachments/${encodeURIComponent(att.id)}`, 'metadados do anexo', AttachmentDownloadSchema);
  const dl = await inboundFetch(meta.download_url, 'download do anexo', { signal: AbortSignal.timeout(20000) });
  const reader = dl.body?.getReader();
  const partes: Uint8Array[] = [];
  let tamanho = 0;
  if (reader) {
    try {
      let item = await reader.read();
      while (!item.done) {
        tamanho += item.value.byteLength;
        if (tamanho > limite) {
          await reader.cancel();
          throw new AnexoGrande();
        }
        partes.push(item.value);
        item = await reader.read();
      }
    } catch (error) {
      if (error instanceof AnexoGrande) throw error;
      throw new InboundContentError('anexo: download interrompido');
    } finally {
      reader.releaseLock();
    }
  }
  return {
    nome: meta.filename ?? att.filename ?? 'anexo',
    mime: (meta.content_type ?? att.content_type ?? 'application/octet-stream').split(';')[0]!.trim().toLowerCase(),
    buf: Buffer.concat(partes, tamanho),
  };
}

async function inboundFetch(url: string, etapa: string, options: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, options);
  } catch {
    throw new InboundContentError(`${etapa}: falha de rede ou timeout`);
  }
  if (!res.ok) throw new InboundContentError(`${etapa}: HTTP ${res.status}`);
  return res;
}

async function resendJson<T>(path: string, etapa: string, schema: z.ZodType<T>): Promise<T> {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new InboundContentError(`${etapa}: API do Resend indisponível`);
  const res = await inboundFetch(`https://api.resend.com/emails/receiving/${path}`, etapa, {
    headers: { Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(15000),
  });
  const parsed = schema.safeParse(await res.json().catch(() => null));
  if (!parsed.success) throw new InboundContentError(`${etapa}: resposta inválida`);
  return parsed.data;
}

/** Texto simples tem precedência sobre HTML. Confirmações só precisam do corpo. */
export async function fetchInboundEmailEnvelope(emailId: string, attachments: InboundAttachmentMeta[] = []) {
  const email = await resendJson(encodeURIComponent(emailId), 'corpo do e-mail', ReceivedEmailSchema);
  const text = email.text?.trim() || (email.html ? stripHtml(email.html) : '');
  const byId = new Map((email.attachments ?? attachments).map((attachment) => [attachment.id, attachment]));
  return { text, html: email.html, attachments: [...byId.values()], from: email.from, to: email.to,
    receivedFor: email.received_for, authentication: email.authentication, headers: email.headers, messageId: email.message_id };
}

export async function fetchInboundEmailContent(
  emailId: string,
  { attachments = [], bodyOnly = false }: { attachments?: InboundAttachmentMeta[]; bodyOnly?: boolean } = {},
): Promise<{ text: string; html: string | null }> {
  const email = await fetchInboundEmailEnvelope(emailId, attachments);
  if (bodyOnly) return { text: email.text, html: email.html };
  const attachmentText = await fetchInboundAttachmentsText(encodeURIComponent(emailId), email.attachments);
  return { text: [email.text, attachmentText].filter(Boolean).join('\n\n'), html: email.html };
}

/**
 * Usa a URL assinada fornecida pelo Resend, sem enviar a chave ao host do download.
 */
async function fetchInboundAttachmentsText(
  emailPath: string,
  attachments: InboundAttachmentMeta[],
): Promise<string> {
  if (attachments.length === 0) return '';

  const { ACCEPTED_MIMES, mimeDoArquivo, parseChatAttachment } = await import('@/lib/chat-attachments');
  const parts: string[] = [];

  for (const att of attachments.slice(0, 8)) {
    const mimeInformado = att.content_type ?? 'application/octet-stream';
    if (att.filename && mimeInformado !== 'application/octet-stream' && !ACCEPTED_MIMES.has(mimeDoArquivo(att.filename, mimeInformado))) continue;
    const meta = await resendJson(`${emailPath}/attachments/${encodeURIComponent(att.id)}`, 'metadados do anexo', AttachmentDownloadSchema);
    const filename = meta.filename ?? att.filename ?? 'anexo';
    const mime = mimeDoArquivo(filename, meta.content_type ?? mimeInformado);
    if (!ACCEPTED_MIMES.has(mime)) continue;
    const dl = await inboundFetch(meta.download_url, 'download do anexo', { signal: AbortSignal.timeout(20000) });
    try {
      const buf = Buffer.from(await dl.arrayBuffer());
      const parsed = await parseChatAttachment({ buf, mime, filename });
      parts.push(`--- ${filename} ---\n${parsed.parsedText.trim()}`);
    } catch {
      throw new InboundContentError('anexo: falha ao ler ou extrair conteúdo');
    }
  }
  return parts.join('\n\n');
}
