import { createHash } from 'node:crypto';
import { getServerSupabase } from '@/lib/db/supabase';
import { AnexoGrande, baixarAnexoRecebido, fetchInboundEmailEnvelope, listarAnexosRecebidos, type InboundAttachmentMeta } from '@/lib/email/inbound';
import { BUCKET, guardarOriginalRecebido, lerOriginalRecebido, OriginalDescartadoNoReset, retomarOriginalRecebido, TAMANHO_MAXIMO } from './documentos';
import { classificarDocumento, normalizarDocumento, valorFiscalOuPago, type LeituraDocumento, type TipoEntrada } from './documento-leitura';
import { lerDocumentoXlsx } from './documento-xlsx';
import { hojeEmBrasilia } from '@/lib/vitrine/datas';
import { remetenteAutenticado } from './remetente';

const LIMITE_ANEXOS = 10;
const SELECAO = 'id, user_id, origem_id, texto, anexos_resend, anexos_listados, tentativas, processar_em, autenticacao_consultada, remetente_verificado';
type EntradaDaFila = {
  id: string;
  user_id: string;
  origem_id: string;
  texto: string;
  anexos_resend: InboundAttachmentMeta[] | null;
  anexos_listados: boolean;
  tentativas: number;
  processar_em: string | null;
  autenticacao_consultada: boolean;
  remetente_verificado: string | null;
};
type Original = { id: string; nome: string; tipo: TipoEntrada };

const revisar = (motivo: string, tipo: TipoEntrada = 'desconhecido'): LeituraDocumento => ({ tipo, linhas: [], motivo });

function originalId(entrada: EntradaDaFila, id: string): string {
  const bytes = createHash('sha256').update(JSON.stringify([BUCKET, entrada.user_id, entrada.id, id])).digest();
  bytes[6] = (bytes[6]! & 15) | 128;
  bytes[8] = (bytes[8]! & 63) | 128;
  const hex = bytes.toString('hex').slice(0, 32);
  return hex.replace(/^(........)(....)(....)(....)/, '$1-$2-$3-$4-');
}

async function interpretar(arquivo: { nome: string; mime: string; buf: Buffer }): Promise<LeituraDocumento> {
  if (/\.xlsx$/i.test(arquivo.nome) || arquivo.mime.endsWith('spreadsheetml.sheet')) {
    try {
      if (arquivo.buf.length > 5 * 1024 * 1024) return revisar('A planilha ultrapassa o limite da leitura automática.');
      return await lerDocumentoXlsx(arquivo.buf);
    } catch {
      return revisar('Não foi possível abrir a planilha. Confira o arquivo original.');
    }
  }
  let texto = '';
  try {
    if (/\.pdf$/i.test(arquivo.nome) || arquivo.mime === 'application/pdf') {
      // @ts-expect-error O módulo interno evita a leitura de fixtures do entry point.
      const pdf = (await import('pdf-parse/lib/pdf-parse.js')).default as (buf: Buffer, op: { max: number }) => Promise<{ text: string }>;
      texto = (await pdf(arquivo.buf, { max: 5 })).text.slice(0, 20000);
    } else if (/\.(xml|txt)$/i.test(arquivo.nome)) {
      texto = arquivo.buf.toString('utf8').slice(0, 20000);
    }
  } catch {
    return revisar('Não foi possível extrair o texto do arquivo original.');
  }
  const tipo = classificarDocumento(texto);
  const valor = valorFiscalOuPago(texto, tipo);
  return {
    ...revisar('O arquivo foi guardado. Confira o original para vincular ou registrar os dados.', tipo),
    ...(valor === null ? {} : { valorDocumento: valor }),
  };
}

async function lerEntrada(entrada: EntradaDaFila, lease: string) {
  const anexos = new Map((entrada.anexos_resend ?? []).map((item) => [item.id, item]));
  let maisAnexos = false;
  if (!entrada.anexos_listados) {
    const { data, has_more } = await listarAnexosRecebidos(entrada.origem_id);
    anexos.clear();
    for (const item of data) anexos.set(item.id, item);
    maisAnexos = !!has_more;
    if (!maisAnexos) {
      const { error } = await atualizarEntrada(entrada, lease, { anexos_resend: [...anexos.values()], anexos_listados: true });
      if (error) throw error;
    }
  }
  const guardados: Original[] = [];
  const leituras: LeituraDocumento[] = [];
  for (const anexo of [...anexos.values()].slice(0, LIMITE_ANEXOS)) {
    try {
      const id = originalId(entrada, anexo.id);
      const metadados = { id, nome: (anexo.filename ?? 'anexo').slice(0, 160), tipo: 'desconhecido' as const };
      const guardado = await lerOriginalRecebido(entrada.user_id, id)
        ?? await retomarOriginalRecebido(entrada.user_id, entrada.id, lease, metadados, anexo.content_type ?? 'application/octet-stream');
      const arquivo = guardado ?? await baixarAnexoRecebido(entrada.origem_id, anexo, TAMANHO_MAXIMO);
      const nome = arquivo.nome.slice(0, 160);
      if (!guardado) {
        await guardarOriginalRecebido(entrada.user_id, entrada.id, lease, { id, nome, tipo: 'desconhecido' }, arquivo);
      }
      const imagemEmbutida = anexo.content_disposition?.toLowerCase().startsWith('inline') && arquivo.mime.startsWith('image/');
      const leitura = await interpretar(arquivo);
      guardados.push({ id, nome, tipo: leitura.tipo });
      if (!imagemEmbutida) leituras.push(leitura);
    } catch (error) {
      if (error instanceof AnexoGrande) leituras.push(revisar('Um anexo excede o limite de 20 MB. Encaminhe-o em um arquivo menor.'));
      else if (error instanceof OriginalDescartadoNoReset) leituras.push(revisar('Um anexo já foi descartado na reinicialização e não foi reimportado.'));
      else throw error;
    }
  }
  if (maisAnexos || anexos.size > LIMITE_ANEXOS) {
    return { guardados, leitura: revisar('Há mais de dez anexos. Divida os arquivos em mensagens menores para reprocessar.') };
  }
  if (leituras.length === 0) {
    return { guardados, leitura: revisar('O e-mail não contém anexo com linhas de procedimentos. Quantidades e totais não identificam cirurgias.', classificarDocumento(entrada.texto)) };
  }
  if (leituras.length > 1) return { guardados, leitura: revisar('Há mais de um anexo. Confira os originais separadamente.') };
  return { guardados, leitura: leituras[0]! };
}

function atualizarEntrada(entrada: EntradaDaFila, lease: string, valores: Record<string, unknown>) {
  return getServerSupabase().from('medico_entradas').update(valores)
    .eq('id', entrada.id).eq('user_id', entrada.user_id).is('tratado_em', null).eq('processar_em', lease);
}

async function processar(entrada: EntradaDaFila, lease: string) {
  const db = getServerSupabase();
  if (!entrada.autenticacao_consultada) {
    const email = await fetchInboundEmailEnvelope(entrada.origem_id);
    const remetente = remetenteAutenticado(entrada.user_id, email);
    const { error } = await atualizarEntrada(entrada, lease, { remetente_verificado: remetente, autenticacao_consultada: true });
    if (error) throw error;
    entrada.remetente_verificado = remetente;
  }
  const { guardados, leitura } = await lerEntrada(entrada, lease);
  const { data: hospitais, error: erroHospitais } = await db.from('medico_hospitais').select('id, nome')
    .eq('user_id', entrada.user_id).eq('exemplo', false);
  if (erroHospitais) throw erroHospitais;
  const linhas = leitura.linhas.map((linha) => {
    const nome = normalizarDocumento(linha.hospital);
    const candidatos = nome ? (hospitais ?? []).filter((h) => normalizarDocumento(h.nome) === nome) : [];
    return { ...linha, hospital_id: candidatos.length === 1 ? candidatos[0]!.id : null };
  });
  let motivo = leitura.motivo;
  if (!motivo && (linhas.length === 0 || linhas.length > 300)) motivo = 'A quantidade de linhas está fora do limite de cadastro automático.';
  if (!motivo && linhas.some((l) => !l.hospital_id)) motivo = 'O hospital indicado no documento não corresponde a um cadastro único.';
  if (!motivo && linhas.some((l) => !l.data || l.data > hojeEmBrasilia())) motivo = 'Há procedimentos sem data válida ou com data futura.';
  const autorizacao = leitura.tipo === 'autorizacao' || leitura.tipo === 'complementar';
  if (!motivo && autorizacao && linhas.some((l) => !l.competencia || l.autorizado === null)) {
    motivo = 'Informe a competência e o valor autorizado de cada procedimento para conferir o demonstrativo.';
  }
  if (!motivo && linhas.some((l) => l.pago !== null || (leitura.tipo === 'cirurgias' && l.autorizado !== null))) {
    motivo = 'O arquivo contém valores de etapas diferentes. Confira antes de registrar.';
  }
  if (!motivo && leitura.tipo === 'cirurgias' && linhas.some((l) => l.previsto === null)) {
    motivo = 'Confira o valor previsto de cada procedimento. Se for zero, informe zero no documento.';
  }
  if (!motivo && !entrada.remetente_verificado) motivo = 'A origem do e-mail não pôde ser autenticada. Confira o original.';
  const pilotos = process.env.AREA_MEDICA_DOCUMENTOS_PILOTOS?.split(',').map((id) => id.trim()).filter(Boolean);
  if (!motivo && (process.env.AREA_MEDICA_DOCUMENTOS_AUTO !== 'true' || (pilotos?.length && !pilotos.includes(entrada.user_id)))) {
    motivo = 'O recebimento está ativo. O cadastro automático ainda não foi liberado para esta conta.';
  }
  if (!motivo && (autorizacao || leitura.tipo === 'cirurgias')) {
    const { error } = await atualizarEntrada(entrada, lease, { anexos_guardados: guardados });
    if (error) throw error;
    const gravado = await db.rpc('aplicar_documento_medico', {
      p_user_id: entrada.user_id, p_entrada_id: entrada.id, p_lease: lease, p_leitura: leitura, p_linhas: linhas,
    });
    if (!gravado.error) return;
    if (!['P0001', '22023'].includes(gravado.error.code)) throw gravado.error;
    const mensagens: Record<string, string> = {
      automacao_inativa: 'Ative a automação e solicite o reprocessamento para cadastrar automaticamente.',
      documentos_desativados: 'O cadastro automático está desligado nas suas Integrações.',
      remetente_nao_autorizado: 'O remetente autenticado não está autorizado para este hospital ou médico.',
    };
    motivo = mensagens[gravado.error.message] ?? 'Há procedimentos sem correspondência única, já conciliados ou com dados divergentes. Confira o original.';
  }
  const { error } = await atualizarEntrada(entrada, lease, {
    leitura: { ...leitura, linhas: leitura.linhas.length > 300 ? [] : leitura.linhas, motivo: motivo ?? 'Confira o documento original.' },
    anexos_guardados: guardados, processar_em: null,
  });
  if (error) throw error;
}

export async function processarDocumentosRecebidos() {
  const db = getServerSupabase();
  const [fila, legado] = await Promise.all([
    db.from('medico_entradas').select(SELECAO).eq('canal', 'email')
      .is('tratado_em', null).lte('processar_em', new Date().toISOString())
      .order('processar_em').order('id').limit(4),
    // A versão anterior não inicializa a fila. Só recupera entradas abertas
    // sem leitura prévia; o reset já remove e bloqueia as que foram apagadas.
    db.from('medico_entradas').select(SELECAO).eq('canal', 'email')
      .is('tratado_em', null).is('processar_em', null).eq('autenticacao_consultada', false)
      .is('leitura', null).order('recebido_em').order('id').limit(1),
  ]);
  if (fila.error || legado.error) throw fila.error ?? legado.error;
  for (const entrada of [...(fila.data ?? []), ...(legado.data ?? [])] as EntradaDaFila[]) {
    const lease = new Date(Date.now() + 15 * 60_000).toISOString();
    const tentativas = entrada.tentativas + 1;
    const registro = db.from('medico_entradas');
    const atualizar = registro.update({ processar_em: lease, tentativas })
      .eq('id', entrada.id).eq('user_id', entrada.user_id).is('tratado_em', null);
    const reserva = await (entrada.processar_em === null
      ? atualizar.is('processar_em', null).eq('autenticacao_consultada', false).is('leitura', null)
      : atualizar.eq('processar_em', entrada.processar_em)).select('id').maybeSingle();
    if (reserva.error || !reserva.data) continue;
    try {
      await processar(entrada, lease);
    } catch {
      console.error('[medico/documentos] falha na rodada de processamento');
      if (tentativas >= 3) {
        const { error: erro } = await db.from('medico_entradas')
          .update({ processar_em: null, leitura: revisar('Não foi possível recuperar ou processar os anexos. Tente reprocessar ou reencaminhe o original.') })
          .eq('id', entrada.id).eq('user_id', entrada.user_id).eq('processar_em', lease).is('tratado_em', null);
        if (erro) console.error('[medico/documentos] falha ao registrar a conferência');
      }
    }
  }
}
