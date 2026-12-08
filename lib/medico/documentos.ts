import { createHash, randomUUID } from 'crypto';

import { getServerSupabase } from '@/lib/db/supabase';

import { RegraMedica } from './service';
import { TIPOS_DE_DOCUMENTO, type Documento, type TipoDeDocumento } from './types';

// Documentos do médico (sub-projeto 108). Bucket privado sem policy: tudo
// passa pelo servidor, com o filtro de user_id explícito. O caminho do arquivo
// começa pelo id do dono e nunca vai para o navegador.

export const BUCKET = 'medico-documentos';
export const TAMANHO_MAXIMO = 20 * 1024 * 1024;
const ACEITOS = /^(application\/pdf|image\/(jpeg|png|webp|heic|heif)|text\/xml|application\/xml|application\/vnd\.openxmlformats-officedocument\.(spreadsheetml\.sheet|wordprocessingml\.document)|application\/vnd\.ms-excel|text\/csv)$/;
const EXTENSOES = /\.(pdf|jpe?g|png|webp|heic|heif|xml|xlsx|xls|docx|csv|ofx|txt)$/i;

const COLUNAS = 'id, demonstrativo_id, tipo, nome, mime, tamanho, created_at';

export function arquivoAceito(nome: string, mime: string): boolean {
  return ACEITOS.test(mime) || EXTENSOES.test(nome);
}

const nomeSeguro = (n: string) => n.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9._-]+/g, '_').slice(-80) || 'arquivo';
export class OriginalDescartadoNoReset extends Error {}

type MetadadosOriginal = { id: string; nome: string; tipo: import('./documento-leitura').TipoEntrada };
type ArquivoOriginal = { nome: string; mime: string; buf: Buffer };
const hashOriginal = (b: Buffer) => createHash('sha256').update(b).digest('hex');

async function reservarOriginal(userId: string, entradaId: string, lease: string, id: string, sha256: string) {
  const reserva = await getServerSupabase().rpc('reservar_original_medico', {
    p_user_id: userId, p_entrada_id: entradaId, p_lease: lease, p_id: id, p_sha256: sha256,
  });
  if (reserva.error?.message === 'original_descartado_em_reset') throw new OriginalDescartadoNoReset();
  if (reserva.error || typeof reserva.data !== 'string') throw new Error('A reserva do original não está disponível.');
  return reserva.data;
}

async function registrarOriginal(userId: string, entradaId: string, lease: string, anexo: MetadadosOriginal, arquivo: ArquivoOriginal, caminho: string) {
  const { data, error } = await getServerSupabase().rpc('registrar_original_medico', {
    p_user_id: userId, p_entrada_id: entradaId, p_lease: lease, p_anexo: anexo,
    p_caminho: caminho, p_mime: arquivo.mime.slice(0, 120), p_tamanho: arquivo.buf.length,
  });
  if (error) throw new Error('Não foi possível registrar o anexo original.');
  if (!data) throw new Error('A reserva do processamento expirou.');
}

export async function guardarOriginalRecebido(
  userId: string, entradaId: string, lease: string, anexo: MetadadosOriginal, arquivo: ArquivoOriginal,
): Promise<void> {
  const sha256 = hashOriginal(arquivo.buf);
  const caminho = await reservarOriginal(userId, entradaId, lease, anexo.id, sha256);
  const storage = getServerSupabase().storage.from(BUCKET);
  const up = await storage.upload(caminho, arquivo.buf, { contentType: 'application/octet-stream', upsert: false });
  if (up.error) {
    if (!['409', 'Duplicate'].includes(String(up.error.statusCode))) throw new Error('Não foi possível guardar o anexo original.');
    const existente = await storage.download(caminho);
    if (existente.error || !existente.data || existente.data.size !== arquivo.buf.length
      || hashOriginal(Buffer.from(await existente.data.arrayBuffer())) !== sha256) {
      throw new Error('O original da tentativa anterior não pôde ser validado.');
    }
  }
  await registrarOriginal(userId, entradaId, lease, anexo, arquivo, caminho);
}

/** Se o upload terminou antes da interrupção, retoma do Storage sem o Resend. */
export async function retomarOriginalRecebido(userId: string, entradaId: string, lease: string, anexo: MetadadosOriginal, mime: string) {
  const db = getServerSupabase();
  const { data, error } = await db.from('medico_originais_upload').select('caminho, sha256')
    .eq('user_id', userId).eq('entrada_id', entradaId).eq('documento_id', anexo.id).eq('estado', 'pendente').maybeSingle();
  if (error) throw new Error('Não foi possível consultar a reserva do original.');
  if (!data) return null;
  const caminho = await reservarOriginal(userId, entradaId, lease, anexo.id, data.sha256);
  if (caminho !== data.caminho) return null;
  const objeto = await db.storage.from(BUCKET).download(caminho);
  if (objeto.error || !objeto.data) return null;
  const buf = Buffer.from(await objeto.data.arrayBuffer());
  if (hashOriginal(buf) !== data.sha256) throw new Error('O conteúdo não corresponde ao original reservado.');
  const arquivo = { nome: anexo.nome, mime, buf };
  await registrarOriginal(userId, entradaId, lease, anexo, arquivo, caminho);
  return arquivo;
}

/** Mantém o cancelamento rastreável, inclusive se o Storage concluir um upload atrasado. */
export async function limparOriginaisInterrompidos() {
  const db = getServerSupabase();
  const { data, error } = await db.rpc('reservar_limpeza_originais_medicos');
  if (error) throw error;
  for (const item of (data ?? []) as { caminho: string; reserva: string }[]) {
    if (!/^[0-9a-f-]{36}\/inbound\/[0-9a-f-]{73}$/.test(item.caminho)) continue;
    const removido = await db.storage.from(BUCKET).remove([item.caminho]);
    if (removido.error) continue;
    const { error: erro } = await db.from('medico_originais_upload')
      .update({ limpar_em: new Date(Date.now() + 30 * 24 * 60 * 60_000).toISOString() })
      .eq('caminho', item.caminho).eq('estado', 'cancelado').eq('limpar_em', item.reserva);
    if (erro) throw erro;
  }
}

export async function lerOriginalRecebido(userId: string, id: string, origem: 'inbound' | 'avulso' = 'inbound') {
  const db = getServerSupabase();
  const { data, error } = await db.from('medico_documentos').select('caminho, nome, mime, tipo, demonstrativo_id')
    .eq('id', id).eq('user_id', userId).maybeSingle();
  if (error) throw new Error('Não foi possível consultar o anexo original.');
  if (!data) return null;
  const caminho = String(data.caminho);
  if (!caminho.startsWith(`${userId}/`)) return null;
  if (origem === 'inbound' ? !caminho.startsWith(`${userId}/inbound/`)
    : caminho.slice(userId.length + 1).includes('/') || data.demonstrativo_id || !['cirurgias', 'demonstrativo'].includes(data.tipo)) return null;
  const arquivo = await db.storage.from(BUCKET).download(data.caminho);
  if (arquivo.error || !arquivo.data) throw new Error('Não foi possível ler o anexo original guardado.');
  return { nome: data.nome as string, mime: data.mime as string, buf: Buffer.from(await arquivo.data.arrayBuffer()) };
}

export async function listarDocumentos(userId: string): Promise<Documento[]> {
  const { data, error } = await getServerSupabase().from('medico_documentos').select(COLUNAS).eq('user_id', userId).order('created_at', { ascending: false }).limit(500);
  if (error) throw new Error(`[medico] ler documentos falhou: ${error.message}`);
  return (data ?? []) as Documento[];
}

export async function guardarDocumento(
  userId: string,
  arquivo: { nome: string; buf: Buffer; mime: string },
  tipo: TipoDeDocumento,
  demonstrativoId: string | null,
): Promise<Documento> {
  if (!TIPOS_DE_DOCUMENTO.includes(tipo)) throw new RegraMedica('Tipo de documento inválido.');
  if (arquivo.buf.length === 0) throw new RegraMedica('O arquivo está vazio.');
  if (arquivo.buf.length > TAMANHO_MAXIMO) throw new RegraMedica('O arquivo passa de 20 MB.');
  if (!arquivoAceito(arquivo.nome, arquivo.mime)) throw new RegraMedica('Envie PDF, foto, XML, Excel, Word, CSV ou OFX.');
  const db = getServerSupabase();
  if (demonstrativoId) {
    const { data } = await db.from('medico_demonstrativos').select('id').eq('user_id', userId).eq('id', demonstrativoId).maybeSingle();
    if (!data) throw new RegraMedica('Registro não encontrado.');
  }

  const caminho = `${userId}/${randomUUID()}-${nomeSeguro(arquivo.nome)}`;
  const up = await db.storage.from(BUCKET).upload(caminho, arquivo.buf, { contentType: arquivo.mime || 'application/octet-stream', upsert: false });
  if (up.error) throw new Error(`[medico] guardar arquivo falhou: ${up.error.message}`);

  const { data, error } = await db
    .from('medico_documentos')
    .insert({ user_id: userId, demonstrativo_id: demonstrativoId, tipo, nome: arquivo.nome.slice(0, 160), mime: arquivo.mime.slice(0, 120), tamanho: arquivo.buf.length, caminho })
    .select(COLUNAS)
    .single();
  if (error || !data) {
    await db.storage.from(BUCKET).remove([caminho]);
    throw new Error(`[medico] registrar documento falhou: ${error?.message}`);
  }
  return data as Documento;
}

/** Link assinado de 2 minutos para o dono baixar. Null se o documento não é dele. */
export async function linkDoDocumento(userId: string, id: string): Promise<string | null> {
  const db = getServerSupabase();
  const { data } = await db.from('medico_documentos').select('caminho, nome').eq('user_id', userId).eq('id', id).maybeSingle();
  if (!data) return null;
  const { data: assinado } = await db.storage.from(BUCKET).createSignedUrl(data.caminho as string, 120, { download: data.nome as string });
  return assinado?.signedUrl ?? null;
}

export async function apagarDocumento(userId: string, id: string): Promise<boolean> {
  const db = getServerSupabase();
  // O trigger pode bloquear o DELETE durante o snapshot. Só toque no objeto
  // depois de o banco confirmar que a linha do médico foi removida.
  const { data, error } = await db.from('medico_documentos').delete()
    .eq('user_id', userId).eq('id', id).select('caminho').maybeSingle();
  if (error || !data) return false;
  const caminho = data.caminho as string;
  if (caminho.startsWith(`${userId}/`)) {
    const referencia = await db.from('medico_documentos').select('id').eq('caminho', caminho).limit(1);
    if (!referencia.error && !referencia.data.length) await db.storage.from(BUCKET).remove([caminho]);
  }
  return true;
}

/** A nota mais recente guardada num recebimento, para ir anexada no envio automático. */
export async function notaGuardada(userId: string, demonstrativoId: string): Promise<{ nome: string; buf: Buffer; mime: string } | null> {
  const db = getServerSupabase();
  const { data } = await db
    .from('medico_documentos')
    .select('caminho, nome, mime')
    .eq('user_id', userId)
    .eq('demonstrativo_id', demonstrativoId)
    .eq('tipo', 'nota')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!data) return null;
  const arquivo = await db.storage.from(BUCKET).download(data.caminho as string);
  if (arquivo.error || !arquivo.data) return null;
  return { nome: data.nome as string, buf: Buffer.from(await arquivo.data.arrayBuffer()), mime: (data.mime as string) || 'application/pdf' };
}
