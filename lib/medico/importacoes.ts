import { createHash, randomUUID } from 'node:crypto';

import { getServerSupabase } from '@/lib/db/supabase';
import { hojeEmBrasilia } from '@/lib/vitrine/datas';

import { casarItens } from './conciliacao';
import { dataDocumento, normalizarDocumento, pacienteValido, procedimentoValido, type LeituraDocumento, type LinhaDocumento } from './documento-leitura';
import { guardarOriginalRecebido, lerOriginalRecebido, TAMANHO_MAXIMO } from './documentos';
import { interpretarDocumento } from './processar-documentos';
import { RegraMedica } from './service';
import type { Cirurgia, Documento, Entrada } from './types';

export const LIMITE_ARQUIVOS_IMPORTACAO = 10;
export const LIMITE_XLSX_LEITURA = 5 * 1024 * 1024;

export type TipoImportacao = 'cirurgias' | 'demonstrativo';
export type SituacaoLinhaImportada = 'novo' | 'duplicado' | 'complementar' | 'incompleto' | 'divergente' | 'necessita_conferencia';

export type LinhaPreviaImportacao = LinhaDocumento & {
  situacao: SituacaoLinhaImportada;
  motivo: string;
};

export type PreviaImportacao = {
  id: string;
  documento: Documento;
  tipo: TipoImportacao;
  hospital: string;
  hospital_id: string;
  competencia: string;
  quantidade: number;
  valor_total: number | null;
  linhas: LinhaPreviaImportacao[];
  motivo: string | null;
};

type Contexto = { tipo: TipoImportacao; hospital_id: string; competencia: string; observacoes?: string };
type Arquivo = { nome: string; mime: string; buf: Buffer };
type SugestoesImportacao = {
  tipo: TipoImportacao | null;
  hospital: string;
  hospitalId: string;
  competencia: string;
  dadosHospital?: LeituraDocumento['hospitalSugerido'];
};
export type LeituraOriginal =
  | { estado: 'duplicado'; mensagem: string }
  | { estado: 'aguardando_conferencia'; sugestoes: SugestoesImportacao; previa?: PreviaImportacao; mensagem?: string };
type ImportacaoPendente = Pick<Entrada, 'id' | 'tratado_em' | 'processar_em' | 'anexos_guardados'>;
const CAMPOS_DOCUMENTO = 'id, demonstrativo_id, tipo, nome, mime, tamanho, created_at';

function validarArquivo(arquivo: Arquivo) {
  if (!arquivo.buf.length) throw new RegraMedica('O arquivo está vazio.');
  if (arquivo.buf.length > TAMANHO_MAXIMO) throw new RegraMedica('O arquivo passa de 20 MB.');
  const pdf = /\.pdf$/i.test(arquivo.nome) || arquivo.mime === 'application/pdf';
  const xlsx = /\.xlsx$/i.test(arquivo.nome) || arquivo.mime.endsWith('spreadsheetml.sheet');
  if (!pdf && !xlsx) throw new RegraMedica('Envie um arquivo XLSX ou um PDF com texto extraível.');
  if (xlsx && arquivo.buf.length > LIMITE_XLSX_LEITURA) throw new RegraMedica('A planilha passa de 5 MB, limite da leitura automática.');
  if (pdf && arquivo.buf.subarray(0, 5).toString('ascii') !== '%PDF-') throw new RegraMedica('O conteúdo não corresponde a um PDF válido.');
  if (xlsx && arquivo.buf.subarray(0, 2).toString('ascii') !== 'PK') throw new RegraMedica('O conteúdo não corresponde a uma planilha XLSX válida.');
}

function competenciaComparavel(valor: string) {
  const iso = /^(\d{4})-(\d{2})$/.exec(valor.trim());
  if (iso) return `${iso[1]}-${iso[2]}`;
  const br = /^(\d{1,2})\/(\d{4})$/.exec(valor.trim());
  if (br) return `${br[2]}-${br[1]!.padStart(2, '0')}`;
  return normalizarDocumento(valor);
}

function contextualizar(leitura: LeituraDocumento, contexto: Contexto, hospital: string) {
  let conflito = false;
  const linhas = leitura.linhas.map((linha) => {
    if (linha.hospital && normalizarDocumento(linha.hospital) !== normalizarDocumento(hospital)) conflito = true;
    if (linha.competencia && competenciaComparavel(linha.competencia) !== competenciaComparavel(contexto.competencia)) conflito = true;
    return {
      ...linha,
      hospital: linha.hospital || hospital,
      competencia: linha.competencia || contexto.competencia,
    };
  });
  return {
    ...leitura,
    linhas: linhas.slice(0, 300),
    motivo: linhas.length > 300 ? 'Divida o documento em arquivos com até 300 procedimentos.'
      : conflito
      ? 'O hospital ou a competência do documento diverge do contexto informado. Confira antes de importar.'
      : leitura.motivo,
  };
}

function linhaValida(linha: LinhaDocumento, tipo: TipoImportacao) {
  return !!linha.data && dataDocumento(linha.data) === linha.data && linha.data <= hojeEmBrasilia()
    && pacienteValido(linha.paciente) && procedimentoValido(linha.procedimento)
    && (tipo === 'cirurgias' ? linha.previsto !== null && linha.autorizado === null && linha.pago === null
      : !!linha.competencia && linha.autorizado !== null && linha.pago === null);
}

function previaDasLinhas(leitura: LeituraDocumento, tipo: TipoImportacao, hospitalId: string, cirurgias: Cirurgia[]): LinhaPreviaImportacao[] {
  return leitura.linhas.map((linha) => {
    if (!linhaValida(linha, tipo)) {
      return { ...linha, situacao: 'incompleto', motivo: 'Há campos obrigatórios ausentes ou inválidos.' };
    }
    const item = { data: linha.data, paciente: linha.paciente, procedimento: linha.procedimento, registro: linha.registro };
    // Na planilha, a correspondência serve só para detectar duplicidades.
    const candidatas = tipo === 'cirurgias'
      ? cirurgias.map((c) => ({ ...c, demonstrativo_id: null, confirmar: false, cancelada_em: null })) : cirurgias;
    const cirurgiaId = casarItens([item], candidatas, hospitalId)[0]?.cirurgia_id ?? null;
    const cirurgia = cirurgiaId ? cirurgias.find((c) => c.id === cirurgiaId) : null;
    if (tipo === 'cirurgias' && cirurgia) {
      if (cirurgia.valor !== null && linha.previsto !== null && Math.abs(cirurgia.valor - linha.previsto) > 0.005) {
        return { ...linha, situacao: 'divergente', motivo: 'Já existe uma cirurgia correspondente com valor previsto diferente.' };
      }
      if (cirurgia.origem === 'demonstrativo') {
        if ((cirurgia.registro && linha.registro && cirurgia.registro.trim().toLowerCase() !== linha.registro.trim().toLowerCase())
          || (cirurgia.convenio && linha.convenio && cirurgia.convenio.trim().toLowerCase() !== linha.convenio.trim().toLowerCase())) {
          return { ...linha, situacao: 'divergente', motivo: 'A guia ou o convênio diverge do cadastro existente.' };
        }
        if ((cirurgia.valor === null && linha.previsto !== null) || (!cirurgia.registro && linha.registro)
          || (!cirurgia.convenio && linha.convenio) || (!cirurgia.competencia && linha.competencia)
          || (['hora', 'funcao', 'atendimento', 'carteirinha', 'senha', 'tuss', 'observacao'] as const)
            .some((campo) => !cirurgia[campo] && linha[campo])) {
          return { ...linha, situacao: 'complementar', motivo: 'Os campos vazios serão completados na cirurgia existente.' };
        }
      }
      return { ...linha, situacao: 'duplicado', motivo: 'A cirurgia já está cadastrada e não será criada novamente.' };
    }
    if (tipo === 'demonstrativo' && !cirurgia) {
      return { ...linha, situacao: 'necessita_conferencia', motivo: 'Não há uma cirurgia correspondente única neste hospital.' };
    }
    if (tipo === 'demonstrativo' && cirurgia) {
      const previsto = cirurgia.valor ?? linha.previsto;
      const diferente = previsto !== null && Math.abs(Number(previsto) - Number(linha.autorizado)) > 0.005;
      return { ...linha, previsto, situacao: 'novo', motivo: diferente
        ? 'O autorizado difere do previsto. Confira o valor antes de confirmar.'
        : 'Procedimento correspondente encontrado.' };
    }
    return { ...linha, situacao: 'novo', motivo: tipo === 'cirurgias' ? 'Novo procedimento.' : 'Correspondência segura encontrada.' };
  });
}

class ImportacaoDuplicada extends RegraMedica {}

async function localizarImportacao(userId: string, sha256: string) {
  const db = getServerSupabase();
  const [upload, email] = await Promise.all([
    db.from('medico_entradas').select('id, tratado_em, processar_em, anexos_guardados').eq('user_id', userId).eq('canal', 'upload').eq('origem_id', `sha256:${sha256}`).maybeSingle(),
    db.from('medico_originais_upload').select('entrada_id').eq('user_id', userId).eq('sha256', sha256).eq('estado', 'gravado'),
  ]);
  if (upload.error || email.error) throw new Error('Não foi possível verificar duplicidades do arquivo.');
  const existente = upload.data as ImportacaoPendente | null;
  if (existente?.tratado_em || email.data?.some((original) => original.entrada_id !== existente?.id)) {
    throw new ImportacaoDuplicada('Este mesmo arquivo já foi recebido ou importado. Consulte o histórico ou a caixa de entrada.');
  }
  if (existente?.processar_em && Date.parse(existente.processar_em) >= Date.now()) {
    throw new RegraMedica('A importação já está sendo processada.');
  }
  return existente;
}

export async function prepararOriginalGuardado(userId: string, documentoId: string, hospitalId = '', competencia = ''): Promise<LeituraOriginal> {
  const arquivo = await lerOriginalRecebido(userId, documentoId, 'avulso');
  if (!arquivo) throw new RegraMedica('O original não está disponível para importação. Confira a aba Documentos.');
  validarArquivo(arquivo);
  const sha256 = createHash('sha256').update(arquivo.buf).digest('hex');
  try {
    const anterior = await localizarImportacao(userId, sha256);
    const anexoAnterior = anterior?.anexos_guardados?.[0];
    if (anexoAnterior && anexoAnterior.id !== documentoId) {
      const canonico = await getServerSupabase().from('medico_documentos').select('id')
        .eq('user_id', userId).eq('id', anexoAnterior.id).maybeSingle();
      if (canonico.error) throw new Error('Não foi possível verificar o original da importação anterior.');
      if (canonico.data) return { estado: 'duplicado', mensagem: 'O mesmo conteúdo já está na conferência de outro original.' };
    }
    const leitura = await interpretarDocumento(arquivo);
    const nomes = [...new Map(leitura.linhas.filter((l) => l.hospital).map((l) => [normalizarDocumento(l.hospital), l.hospital])).values()];
    const competencias = [...new Set(leitura.linhas.map((l) => competenciaComparavel(l.competencia)).filter(Boolean))];
    const hospital = nomes.length === 1 ? nomes[0]! : '';
    const hospitais = await getServerSupabase().from('medico_hospitais').select('id,nome')
      .eq('user_id', userId).eq('exemplo', false);
    if (hospitais.error) throw new Error('Não foi possível consultar os hospitais.');
    const candidatos = hospital ? (hospitais.data ?? []).filter((h) => normalizarDocumento(h.nome) === normalizarDocumento(hospital)) : [];
    const tipo = leitura.tipo === 'cirurgias' ? 'cirurgias' : ['autorizacao', 'complementar'].includes(leitura.tipo) ? 'demonstrativo' : null;
    const sugestoes: SugestoesImportacao = {
      tipo, hospital, hospitalId: candidatos.length === 1 ? candidatos[0]!.id : '',
      competencia: competencias.length === 1 ? competencias[0]! : '', dadosHospital: leitura.hospitalSugerido,
    };
    const contexto = { hospital_id: hospitalId || sugestoes.hospitalId, competencia: competencia || sugestoes.competencia };
    if (leitura.motivo || !tipo || !contexto.hospital_id || !contexto.competencia) {
      return { estado: 'aguardando_conferencia', sugestoes, mensagem: leitura.motivo ??
        (tipo ? 'Confirme o hospital e a competência para montar a prévia.' : 'O tipo do arquivo não pôde ser identificado com segurança.') };
    }
    const previa = await criarPreviaImportacao(userId, arquivo, { ...contexto, tipo }, { id: documentoId, leitura });
    return { estado: 'aguardando_conferencia', sugestoes, previa };
  } catch (error) {
    if (error instanceof ImportacaoDuplicada) return { estado: 'duplicado', mensagem: error.message };
    throw error;
  }
}

export async function criarPreviaImportacao(userId: string, arquivo: Arquivo, contexto: Contexto,
  guardado?: { id: string; leitura: LeituraDocumento },
): Promise<PreviaImportacao> {
  validarArquivo(arquivo);
  if (!contexto.competencia.trim() || contexto.competencia.length > 120) throw new RegraMedica('Informe uma competência válida.');
  const db = getServerSupabase();
  const hospitalResult = await db.from('medico_hospitais').select('id, nome').eq('user_id', userId).eq('id', contexto.hospital_id).eq('exemplo', false).maybeSingle();
  if (hospitalResult.error) throw new Error('Não foi possível validar o hospital.');
  if (!hospitalResult.data) throw new RegraMedica('Escolha um hospital cadastrado na sua conta.');
  const sha256 = createHash('sha256').update(arquivo.buf).digest('hex');
  const anterior = await localizarImportacao(userId, sha256);

  const interpretada = guardado?.leitura ?? await interpretarDocumento(arquivo);
  const leitura = contextualizar(interpretada, contexto, hospitalResult.data.nome);
  const tipoCompativel = contexto.tipo === 'cirurgias'
    ? leitura.tipo === 'cirurgias'
    : leitura.tipo === 'autorizacao' || leitura.tipo === 'complementar';
  if (!tipoCompativel && !leitura.motivo) leitura.motivo = 'O tipo do documento não corresponde à importação escolhida.';

  const detalhes = { contexto, leitura, texto: (contexto.observacoes ?? '').slice(0, 2_000) };
  const { id, documentoId } = anterior?.anexos_guardados?.[0]
    ? await atualizarPrevia(userId, anterior, sha256, detalhes, arquivo, guardado?.id)
    : await guardarNovaPrevia(userId, anterior, sha256, detalhes, arquivo, guardado?.id);

  const [documentoResult, cirurgiasResult] = await Promise.all([
    db.from('medico_documentos').select(CAMPOS_DOCUMENTO)
      .eq('user_id', userId).eq('id', documentoId).maybeSingle(),
    db.from('medico_cirurgias').select('id, hospital_id, data, paciente, procedimento, registro, convenio, competencia, origem, hora, funcao, atendimento, carteirinha, senha, tuss, observacao, valor, demonstrativo_id, confirmar, cancelada_em')
      .eq('user_id', userId).eq('hospital_id', contexto.hospital_id).limit(2_000),
  ]);
  if (documentoResult.error || !documentoResult.data) throw new RegraMedica('O arquivo já não está disponível para confirmação.');
  if (cirurgiasResult.error) throw new Error('Não foi possível comparar os procedimentos.');
  const cirurgias = (cirurgiasResult.data ?? []) as unknown as Cirurgia[];
  const linhas = previaDasLinhas(leitura, contexto.tipo, contexto.hospital_id, cirurgias);
  const valores = linhas.map((linha) => contexto.tipo === 'cirurgias' ? linha.previsto : linha.autorizado);
  const valorTotal = valores.every((valor) => valor !== null) ? valores.reduce<number>((s, valor) => s + Number(valor), 0) : null;
  return {
    id,
    documento: documentoResult.data as Documento,
    tipo: contexto.tipo,
    hospital: hospitalResult.data.nome,
    hospital_id: contexto.hospital_id,
    competencia: contexto.competencia,
    quantidade: linhas.length,
    valor_total: valorTotal,
    linhas,
    motivo: !tipoCompativel ? 'O arquivo não foi classificado com segurança no tipo escolhido.' : leitura.motivo,
  };
}

type DetalhesDaPrevia = { contexto: Contexto; leitura: LeituraDocumento; texto: string };

async function atualizarPrevia(userId: string, anterior: ImportacaoPendente, sha256: string, detalhes: DetalhesDaPrevia, arquivo: Arquivo, guardadoId?: string) {
  const db = getServerSupabase();
  const anexo = anterior.anexos_guardados![0]!;
  const documento = await db.from('medico_documentos').select('id').eq('user_id', userId).eq('id', anexo.id).maybeSingle();
  if (documento.error) throw new Error('Não foi possível consultar o arquivo original.');
  if (!documento.data) return guardarNovaPrevia(userId, anterior, sha256, detalhes, arquivo, guardadoId);
  const atualizar = db.from('medico_entradas').update({ ...detalhes, processar_em: null, anexos_guardados: [{ ...anexo, tipo: detalhes.leitura.tipo }] })
    .eq('user_id', userId).eq('id', anterior.id).eq('canal', 'upload').is('tratado_em', null);
  const resultado = await (anterior.processar_em ? atualizar.eq('processar_em', anterior.processar_em) : atualizar.is('processar_em', null)).select('id').maybeSingle();
  if (resultado.error || !resultado.data) throw new RegraMedica('O estado da importação mudou. Confira o histórico e tente novamente.');
  return { id: anterior.id, documentoId: anexo.id };
}

async function guardarNovaPrevia(userId: string, anterior: ImportacaoPendente | null, sha256: string, detalhes: DetalhesDaPrevia, arquivo: Arquivo, guardadoId?: string) {
  const db = getServerSupabase();
  const lease = new Date(Date.now() + 15 * 60_000).toISOString();
  if (anterior) {
    const excluir = db.from('medico_entradas').delete().eq('user_id', userId).eq('id', anterior.id)
      .eq('canal', 'upload').is('tratado_em', null);
    const removida = await (anterior.processar_em ? excluir.eq('processar_em', anterior.processar_em) : excluir.is('processar_em', null)).select('id').maybeSingle();
    if (removida.error || !removida.data) throw new RegraMedica('O estado da importação mudou. Confira o histórico e tente novamente.');
  }
  const entrada = await db.from('medico_entradas').insert({
    ...detalhes, user_id: userId, canal: 'upload', origem_id: `sha256:${sha256}`, remetente: 'upload autenticado',
    assunto: arquivo.nome.slice(0, 300), autenticacao_consultada: true, anexos_listados: true,
    processar_em: guardadoId ? null : lease,
    ...(guardadoId ? { anexos_guardados: [{ id: guardadoId, nome: arquivo.nome, tipo: detalhes.leitura.tipo }] } : {}),
  }).select('id').single();
  if (entrada.error?.code === '23505') throw new ImportacaoDuplicada('O arquivo já consta no histórico. Abra a importação existente.');
  if (entrada.error?.code === '23514') throw new RegraMedica('A importação está indisponível durante a reinicialização dos dados.');
  if (entrada.error || !entrada.data) throw new Error('Não foi possível registrar a importação.');
  const id = entrada.data.id;
  if (guardadoId) return { id, documentoId: guardadoId };
  const documentoId = randomUUID();
  try {
    await guardarOriginalRecebido(userId, id, lease, { id: documentoId, nome: arquivo.nome.slice(0, 160), tipo: detalhes.leitura.tipo }, arquivo);
  } catch (error) {
    await db.from('medico_entradas').delete().eq('user_id', userId).eq('id', id).eq('canal', 'upload').eq('processar_em', lease);
    throw error;
  }
  return { id, documentoId };
}

export async function confirmarImportacao(userId: string, id: string) {
  const db = getServerSupabase();
  const entradaResult = await db.from('medico_entradas').select('id, contexto, leitura, anexos_guardados, processar_em')
    .eq('id', id).eq('user_id', userId).eq('canal', 'upload').is('tratado_em', null).maybeSingle();
  if (entradaResult.error) throw new Error('Não foi possível consultar a importação.');
  if (!entradaResult.data) throw new RegraMedica('Importação não encontrada ou já concluída.');
  const entrada = entradaResult.data as unknown as Pick<Entrada, 'id' | 'contexto' | 'leitura' | 'anexos_guardados' | 'processar_em'>;
  if (entrada.processar_em && Date.parse(entrada.processar_em) >= Date.now()) throw new RegraMedica('A importação já está sendo processada.');
  if (!entrada.contexto || !entrada.leitura || !entrada.anexos_guardados?.length) throw new RegraMedica('A prévia desta importação não está disponível.');
  const contexto = entrada.contexto;
  const leitura = entrada.leitura;
  const tipoCompativel = contexto.tipo === 'cirurgias' ? leitura.tipo === 'cirurgias' : ['autorizacao', 'complementar'].includes(leitura.tipo);
  if (!tipoCompativel || leitura.motivo) throw new RegraMedica(leitura.motivo ?? 'Confira o tipo do documento antes de importar.');
  if (!leitura.linhas.length || leitura.linhas.some((linha) => !linhaValida(linha, contexto.tipo))) {
    throw new RegraMedica('Há linhas incompletas ou inválidas. Confira a prévia antes de confirmar.');
  }
  const lease = new Date(Date.now() + 15 * 60_000).toISOString();
  const reserva = db.from('medico_entradas').update({ processar_em: lease, tentativas: 1 })
    .eq('id', id).eq('user_id', userId).eq('canal', 'upload').is('tratado_em', null);
  const reservado = await (entrada.processar_em ? reserva.eq('processar_em', entrada.processar_em) : reserva.is('processar_em', null))
    .select('id').maybeSingle();
  if (reservado.error) throw new Error(`Não foi possível reservar a importação: ${reservado.error.code}`);
  if (!reservado.data) throw new RegraMedica('A importação já está sendo processada.');
  const linhas = leitura.linhas.map((linha) => ({ ...linha, hospital_id: contexto.hospital_id }));
  const aplicado = await db.rpc('aplicar_documento_medico', {
    p_user_id: userId, p_entrada_id: id, p_lease: lease, p_leitura: leitura, p_linhas: linhas,
  });
  if (!aplicado.error && aplicado.data) return { ok: true };
  await db.from('medico_entradas').update({ processar_em: null }).eq('id', id).eq('user_id', userId).eq('processar_em', lease);
  if (aplicado.error?.message === 'cobranca_demonstrativo_em_despacho') {
    throw new RegraMedica('A solicitação de demonstrativo está em envio. Confirme a importação após a conclusão.');
  }
  if (aplicado.error?.message === 'conflito_importacao_cirurgia') throw new RegraMedica('A planilha contém dados que divergem do cadastro. Confira a cirurgia existente.');
  if (aplicado.error?.code === 'P0001') throw new RegraMedica('Há duplicidades, correspondências ambíguas ou divergências. Confira as linhas antes de tentar novamente.');
  if (aplicado.error?.code === '22023') throw new RegraMedica('Confira os campos obrigatórios e os valores de cada linha.');
  throw new Error(`Não foi possível aplicar a importação: ${aplicado.error?.message ?? 'resultado inválido'}`);
}
