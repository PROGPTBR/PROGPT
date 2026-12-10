import { createHash } from 'node:crypto';
import { getServerSupabase } from '@/lib/db/supabase';
import { AnexoGrande, baixarAnexoRecebido, fetchInboundEmailEnvelope, listarAnexosRecebidos, type InboundAttachmentMeta } from '@/lib/email/inbound';
import { BUCKET, guardarOriginalRecebido, lerOriginalRecebido, OriginalDescartadoNoReset, retomarOriginalRecebido, TAMANHO_MAXIMO } from './documentos';
import { classificarDocumento, normalizarDocumento, valorFiscalOuPago, type LeituraDocumento, type TipoEntrada } from './documento-leitura';
import { lerDocumentoXlsx } from './documento-xlsx';
import { lerDocumentoPdf } from './documento-pdf';
import { hojeEmBrasilia } from '@/lib/vitrine/datas';
import { remetenteAutenticado } from './remetente';
import { cabecalhosDeResposta, referenciasOutbox } from './correlacao-email';
import { validarNfseNacional, verificadorFiscalConfigurado } from './validacao-fiscal';
import { financeiraHabilitada } from './controles-financeiros';
import { empresaMedicaCompleta, hospitalFiscalmenteCompleto } from './identificacao-fiscal';
import { demonstrativoDoUsuario } from './service';
import { medicoEhPiloto, medicosPilotos } from './pilotos';

const LIMITE_ANEXOS = 10;
const SELECAO = 'id, user_id, origem_id, assunto, texto, anexos_resend, anexos_listados, tentativas, processar_em, autenticacao_consultada, remetente_verificado, cabecalhos_medicos';
type EntradaDaFila = {
  id: string;
  user_id: string;
  origem_id: string;
  assunto: string;
  texto: string;
  anexos_resend: InboundAttachmentMeta[] | null;
  anexos_listados: boolean;
  tentativas: number;
  processar_em: string | null;
  autenticacao_consultada: boolean;
  remetente_verificado: string | null;
  cabecalhos_medicos?: Record<string, string> | null;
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

export async function interpretarDocumento(arquivo: { nome: string; mime: string; buf: Buffer }): Promise<LeituraDocumento> {
  if (/\.xlsx$/i.test(arquivo.nome) || arquivo.mime.endsWith('spreadsheetml.sheet')) {
    try {
      if (arquivo.buf.length > 5 * 1024 * 1024) return revisar('A planilha ultrapassa o limite da leitura automática.');
      return await lerDocumentoXlsx(arquivo.buf);
    } catch {
      return revisar('Não foi possível abrir a planilha. Confira o arquivo original.');
    }
  }
  if (/\.pdf$/i.test(arquivo.nome) || arquivo.mime === 'application/pdf') return lerDocumentoPdf(arquivo.buf);
  const texto = /\.(xml|txt)$/i.test(arquivo.nome) ? arquivo.buf.toString('utf8').slice(0, 20000) : '';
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
      const leitura = await interpretarDocumento(arquivo);
      guardados.push({ id, nome, tipo: leitura.tipo });
      if (!imagemEmbutida) {
        if (['cirurgias', 'autorizacao', 'complementar'].includes(leitura.tipo)) {
          const hash = createHash('sha256').update(arquivo.buf).digest('hex');
          const db = getServerSupabase();
          const origem = `sha256:${hash}`;
          const [upload, descarte] = await Promise.all([
            db.from('medico_entradas').select('id').eq('user_id', entrada.user_id)
              .eq('canal', 'upload').eq('origem_id', origem).not('tratado_em', 'is', null).maybeSingle(),
            db.from('medico_entrada_descartes').select('origem_id').eq('user_id', entrada.user_id)
              .eq('canal', 'upload').eq('origem_id', origem).maybeSingle(),
          ]);
          if (upload.error || descarte.error) throw new Error('Não foi possível conferir o histórico de importação.');
          if (descarte.data) leitura.motivo = 'Este conteúdo já foi descartado na reinicialização e não foi reimportado.';
          else if (upload.data) {
            leitura.motivo = 'Arquivo duplicado. O conteúdo já foi importado. O original deste e-mail foi preservado.';
            leitura.duplicado = true;
          }
        }
        leituras.push(leitura);
      }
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
  if (leituras.length > 1) {
    const xmlFiscal = guardados.filter((a) => a.tipo === 'nota' && /\.xml$/i.test(a.nome));
    if (xmlFiscal.length === 1 && leituras.every((l) => l.tipo === 'nota')) {
      return { guardados, leitura: revisar('Há mais de uma representação da nota. A autenticação fiscal usa o XML original.', 'nota') };
    }
    return { guardados, leitura: revisar('Há mais de um anexo. Confira os originais separadamente.') };
  }
  return { guardados, leitura: leituras[0]! };
}

function atualizarEntrada(entrada: EntradaDaFila, lease: string, valores: Record<string, unknown>) {
  return getServerSupabase().from('medico_entradas').update(valores)
    .eq('id', entrada.id).eq('user_id', entrada.user_id).is('tratado_em', null).eq('processar_em', lease);
}

async function processar(entrada: EntradaDaFila, lease: string) {
  const db = getServerSupabase();
  const piloto = medicoEhPiloto(entrada.user_id);
  const escopo = process.env.AREA_MEDICA_DOCUMENTOS_ESCOPO;
  const soDemonstrativos = escopo === 'demonstrativos';
  const pilotosDocumentais = process.env.AREA_MEDICA_DOCUMENTOS_PILOTOS?.split(',').map((id) => id.trim().toLowerCase()).filter(Boolean) ?? [];
  if (!entrada.autenticacao_consultada) {
    const email = await fetchInboundEmailEnvelope(entrada.origem_id);
    const remetente = remetenteAutenticado(entrada.user_id, email);
    const cabecalhos = cabecalhosDeResposta(email.headers, email.messageId);
    const { error } = await atualizarEntrada(entrada, lease, {
      remetente_verificado: remetente, autenticacao_consultada: true,
      cabecalhos_medicos: remetente ? cabecalhos : null,
    });
    if (error) throw error;
    entrada.remetente_verificado = remetente;
    entrada.cabecalhos_medicos = remetente ? cabecalhos : null;
  }
  const { guardados, leitura } = await lerEntrada(entrada, lease);
  const autorizacao = leitura.tipo === 'autorizacao' || leitura.tipo === 'complementar';
  const referencias = referenciasOutbox(entrada.assunto ?? '', entrada.cabecalhos_medicos);
  if (!escopo && referencias.length === 1 && entrada.remetente_verificado) {
    const correlacao = await db.rpc('registrar_resposta_outbox_medico', {
      p_user_id: entrada.user_id, p_entrada: entrada.id, p_outbox: referencias[0]!, p_lease: lease,
    });
    if (correlacao.error) throw correlacao.error;
    if (['envio_nota', 'cobranca_pagamento', 'cobranca_divergencia'].includes(correlacao.data)
      || (correlacao.data === 'cobranca_demonstrativo' && !autorizacao)) {
      const r = await atualizarEntrada(entrada, lease, {
        leitura: { ...leitura, motivo: 'Resposta do hospital vinculada. A cobrança fica suspensa até a conferência.' },
        anexos_guardados: guardados, processar_em: null,
      });
      if (r.error) throw r.error;
      return;
    }
  }
  let respostaDoContador: string | null = null;
  const referenciasDoCabecalho = referenciasOutbox('', entrada.cabecalhos_medicos);
  if (soDemonstrativos && piloto && process.env.AREA_MEDICA_RECEBER_NOTA_CONTADOR === 'true'
      && leitura.tipo === 'nota' && guardados.some((a) => a.tipo === 'nota')
      && entrada.remetente_verificado && referencias.length === 1 && referenciasDoCabecalho.includes(referencias[0]!)) {
    const [cadastro, pedido] = await Promise.all([
      db.from('medico_config').select('contador_email').eq('user_id', entrada.user_id).maybeSingle(),
      db.from('medico_outbox').select('id,demonstrativo_id,destinatario').eq('user_id', entrada.user_id)
        .eq('id', referencias[0]!).eq('status', 'enviado').not('enviado_em', 'is', null)
        .in('acao', ['pedido_nota', 'lembrete_contador']).maybeSingle(),
    ]);
    if (cadastro.error || pedido.error) throw new Error('Falha ao consultar a resposta do contador.');
    const remetente = entrada.remetente_verificado;
    if (cadastro.data?.contador_email.trim().toLowerCase() === remetente
        && pedido.data?.destinatario?.trim().toLowerCase() === remetente && pedido.data.demonstrativo_id) {
      const { data: nota, error } = await db.from('medico_demonstrativos').select('valor_total')
        .eq('user_id', entrada.user_id).eq('id', pedido.data.demonstrativo_id).maybeSingle();
      if (error) throw error;
      if (nota) {
        respostaDoContador = pedido.data.id;
        leitura.demonstrativoSugerido = pedido.data.demonstrativo_id;
        leitura.motivo = leitura.valorDocumento != null && Math.round(leitura.valorDocumento * 100) === Math.round(Number(nota.valor_total) * 100)
          ? 'Nota recebida do contador e aguardando validação fiscal.'
          : 'Nota recebida do contador. Confira o valor e a autenticidade antes de validar.';
      }
    }
  }
  if (!escopo && leitura.tipo === 'nota' && referencias.length === 1 && entrada.remetente_verificado) {
    const [contador, pedido] = await Promise.all([
      db.from('medico_config').select('contador_email').eq('user_id', entrada.user_id).maybeSingle(),
      db.from('medico_outbox').select('demonstrativo_id').eq('user_id', entrada.user_id)
        .eq('id', referencias[0]!).eq('status', 'enviado').in('acao', ['pedido_nota','lembrete_contador']).maybeSingle(),
    ]);
    if (contador.error || pedido.error) throw new Error('Falha ao consultar a referência do faturamento.');
    if (pedido.data && contador.data?.contador_email?.trim().toLowerCase() === entrada.remetente_verificado) {
      const { data: nota, error } = await db.from('medico_demonstrativos').select('referencia, valor_total')
        .eq('user_id', entrada.user_id).eq('id', pedido.data.demonstrativo_id).maybeSingle();
      if (error) throw error;
      if (nota) {
        const confere = leitura.valorDocumento !== undefined && Math.round(leitura.valorDocumento * 100) === Math.round(Number(nota.valor_total) * 100);
        leitura.motivo = confere
          ? 'Resposta do contador identificada. Confira a autenticidade fiscal do anexo antes de vincular e encaminhar.'
          : 'Resposta do contador identificada. O valor não foi confirmado. Confira o anexo antes de vincular.';
        leitura.demonstrativoSugerido = pedido.data.demonstrativo_id;
        const fiscais = guardados.filter((a) => a.tipo === 'nota' && /\.xml$/i.test(a.nome));
        if (fiscais.length === 1 && piloto && financeiraHabilitada('envio_nota') && verificadorFiscalConfigurado()) {
          const [origem, alvo, config] = await Promise.all([
            lerOriginalRecebido(entrada.user_id, fiscais[0]!.id),
            demonstrativoDoUsuario(entrada.user_id, pedido.data.demonstrativo_id),
            db.from('medico_config').select('empresa_cnpj, empresa_nome').eq('user_id', entrada.user_id).maybeSingle(),
          ]);
          if (alvo && (!config.data || config.error || !empresaMedicaCompleta(config.data) || !hospitalFiscalmenteCompleto(alvo.hospital))) {
            leitura.motivo = 'Regularize o CNPJ e a razão social da empresa médica e do hospital antes da validação fiscal automática.';
          } else if (origem && alvo?.d.nota_pedida_em && config.data) {
            const validacao = await validarNfseNacional(entrada.user_id, origem.buf, {
              emitente: config.data.empresa_cnpj, tomador: alvo.hospital.cnpj ?? '', razao: alvo.hospital.razao_social ?? '',
              total: alvo.d.valor_total, pedidoEm: alvo.d.nota_pedida_em,
            });
            if (validacao.ok && !alvo.d.nota_emitida_em && medicoEhPiloto(entrada.user_id)) {
              const salva = await atualizarEntrada(entrada, lease, { leitura, anexos_guardados: guardados, processar_em: null });
              if (salva.error) throw salva.error;
              const fiscal = validacao.dados;
              const vinculo = await db.rpc('vincular_evidencia_nota_medica', {
                p_user_id: entrada.user_id, p_entrada: entrada.id, p_documento: fiscais[0]!.id, p_numero: fiscal.numero,
                p_data: fiscal.emitidaEm, p_total: fiscal.brutoCentavos / 100, p_liquido: fiscal.liquidoCentavos / 100,
                p_sha256: fiscal.sha256, p_destinatario: null, p_fonte: validacao.fonte, p_fiscal: fiscal,
              });
              if (!vinculo.data) {
                await db.from('medico_entradas').update({ leitura: { ...leitura, motivo: 'Vínculo não aplicado. Confira se a nota já foi emitida ou se a chave fiscal já existe.' } })
                  .eq('id', entrada.id).eq('user_id', entrada.user_id).is('tratado_em', null).is('processar_em', null);
              }
              return;
            }
            if (validacao.ok) {
              leitura.motivo = 'Já existe uma nota fiscal neste demonstrativo. A nova resposta precisa de conferência.';
            } else {
              leitura.motivo = validacao.motivo;
              if ('situacao' in validacao && ('cancelada' === validacao.situacao || 'substituida' === validacao.situacao) &&
                validacao.chave === alvo.d.chave_fiscal) {
                const suspensa = await db.from('medico_demonstrativos').update({ contestacao_aberta: true })
                  .eq('id', alvo.d.id).eq('user_id', entrada.user_id).eq('chave_fiscal', validacao.chave);
                if (suspensa.error) throw suspensa.error;
              }
            }
          }
        }
      }
    }
  }
  const { data: hospitais, error: erroHospitais } = await db.from('medico_hospitais').select('id, nome, cnpj, razao_social')
    .eq('user_id', entrada.user_id).eq('exemplo', false);
  if (erroHospitais) throw erroHospitais;
  const linhas = leitura.linhas.map((linha) => {
    const nome = normalizarDocumento(linha.hospital);
    const candidatos = nome ? (hospitais ?? []).filter((h) => normalizarDocumento(h.nome) === nome) : [];
    return { ...linha, hospital_id: candidatos.length === 1 ? candidatos[0]!.id : null };
  });
  let motivo = autorizacao && leitura.parcialSeguro ? null : leitura.motivo;
  const identidade = leitura.hospitalSugerido;
  if (!motivo && autorizacao && identidade) {
    const ids = new Set(linhas.map((l) => l.hospital_id));
    const hospital = ids.size === 1 ? hospitais?.find((h) => ids.has(h.id)) : undefined;
    const cnpjDivergente = identidade.cnpj && hospital?.cnpj && identidade.cnpj !== hospital.cnpj;
    const razaoDivergente = identidade.razaoSocial && hospital?.razao_social
      && normalizarDocumento(identidade.razaoSocial) !== normalizarDocumento(hospital.razao_social);
    if (cnpjDivergente || razaoDivergente) motivo = 'A identificação fiscal do hospital diverge do cadastro. Confira o original.';
  }
  if (!motivo && (linhas.length === 0 || linhas.length > 300)) motivo = 'A quantidade de linhas está fora do limite de cadastro automático.';
  if (!autorizacao && !motivo && linhas.some((l) => !l.hospital_id)) motivo = 'O hospital indicado no documento não corresponde a um cadastro único.';
  if (!autorizacao && !motivo && linhas.some((l) => !l.data || l.data > hojeEmBrasilia())) motivo = 'Há procedimentos sem data válida ou com data futura.';
  if (!autorizacao && !motivo && linhas.some((l) => l.pago !== null || l.autorizado !== null)) {
    motivo = 'O arquivo contém valores de etapas diferentes. Confira antes de registrar.';
  }
  if (!motivo && leitura.tipo === 'cirurgias' && linhas.some((l) => l.previsto === null)) {
    motivo = 'Confira o valor previsto de cada procedimento. Se for zero, informe zero no documento.';
  }
  if (!motivo && !entrada.remetente_verificado) motivo = 'A origem do e-mail não pôde ser autenticada. Confira o original.';
  const exigePilotoDocumental = soDemonstrativos || pilotosDocumentais.length > 0;
  if (!motivo && soDemonstrativos && !autorizacao) {
    motivo = 'Somente demonstrativos de autorização estão liberados para cadastro automático. Confira o original.';
  }
  if (!motivo && (!piloto || process.env.AREA_MEDICA_DOCUMENTOS_AUTO !== 'true' ||
    (!!escopo && !soDemonstrativos) || (exigePilotoDocumental && !pilotosDocumentais.includes(entrada.user_id.toLowerCase())))) {
    motivo = 'O recebimento está ativo. O cadastro automático ainda não foi liberado para esta conta.';
  }
  const leituraComHospitais = { ...leitura, linhas: linhas.length > 300 ? [] : linhas };
  if (autorizacao && entrada.remetente_verificado && !leitura.duplicado) {
    const publicada = await db.rpc('registrar_leitura_autorizacao_medica', {
      p_user_id: entrada.user_id, p_entrada_id: entrada.id, p_lease: lease,
      p_leitura: leituraComHospitais, p_anexos: guardados,
    });
    if (publicada.error) throw publicada.error;
    if (publicada.data === false) return;
  }
  if (!motivo && (autorizacao || leitura.tipo === 'cirurgias')) {
    if (!autorizacao) {
      const { error } = await atualizarEntrada(entrada, lease, { anexos_guardados: guardados });
      if (error) throw error;
    }
    const gravado = await db.rpc(autorizacao ? 'conciliar_autorizacao_recebida' : 'aplicar_documento_medico', {
      p_user_id: entrada.user_id, p_entrada_id: entrada.id, p_lease: lease, p_leitura: leituraComHospitais, p_linhas: linhas,
    });
    if (!gravado.error) return;
    if (gravado.error.message === 'cobranca_demonstrativo_em_despacho') {
      const { error } = await atualizarEntrada(entrada, lease, {
        anexos_guardados: guardados, processar_em: new Date(Date.now() + 60_000).toISOString(), tentativas: entrada.tentativas,
      });
      if (error) throw error;
      return;
    }
    if (!['P0001', '22023'].includes(gravado.error.code)) throw gravado.error;
    const mensagens: Record<string, string> = {
      automacao_inativa: 'Ative a automação e solicite o reprocessamento para cadastrar automaticamente.',
      documentos_desativados: 'O cadastro automático está desligado nas suas Integrações.',
      remetente_nao_autorizado: 'O remetente autenticado não está autorizado para este hospital ou médico.',
      hospital_ou_competencia_ambigua: 'O hospital não corresponde a um cadastro único ou a competência é ambígua. Confira o demonstrativo.',
      demonstrativo_revisao_financeira: 'Uma versão já foi registrada. Confira o original sem alterar o faturamento existente.',
      cirurgia_nao_realizada: 'Confirme na Agenda a realização das cirurgias correspondentes antes de conciliá-las.',
    };
    motivo = mensagens[gravado.error.message] ?? 'Há procedimentos sem correspondência única, já conciliados ou com dados divergentes. Confira o original.';
  }
  const { error } = await atualizarEntrada(entrada, lease, {
    leitura: { ...leituraComHospitais, motivo: motivo ?? 'Confira o documento original.' },
    anexos_guardados: guardados, processar_em: null,
    ...(respostaDoContador ? { referencia_outbox: respostaDoContador } : {}),
    ...(autorizacao && leitura.duplicado ? { tratado_em: new Date().toISOString() } : {}),
  });
  if (error) throw error;
}

async function processarEntrada(entrada: EntradaDaFila, manual = false) {
  const db = getServerSupabase();
  if (!manual && !medicoEhPiloto(entrada.user_id)) return false;
  const lease = new Date(Date.now() + 15 * 60_000).toISOString();
  const tentativas = manual ? 1 : entrada.tentativas + 1;
  const atualizar = db.from('medico_entradas').update({ processar_em: lease, tentativas })
    .eq('id', entrada.id).eq('user_id', entrada.user_id).is('tratado_em', null);
  const reserva = await (entrada.processar_em === null
    ? atualizar.is('processar_em', null)
    : atualizar.eq('processar_em', entrada.processar_em)).select('id').maybeSingle();
  if (reserva.error) throw reserva.error;
  if (!reserva.data) return false;
  try {
    await processar(entrada, lease);
  } catch {
    console.error('[medico/documentos] falha na rodada de processamento');
    if (manual || tentativas >= 3) {
      const { error } = await atualizarEntrada(entrada, lease, {
        processar_em: null, leitura: revisar('Não foi possível recuperar ou processar os anexos. Tente reprocessar ou reencaminhe o original.'),
      });
      if (error) throw error;
    }
  }
  return true;
}

export async function processarDocumentoSobDemanda(userId: string, id: string) {
  const { data, error } = await getServerSupabase().from('medico_entradas').select(SELECAO)
    .eq('user_id', userId).eq('id', id).eq('canal', 'email').is('tratado_em', null).maybeSingle();
  if (error) throw error;
  const entrada = data as EntradaDaFila | null;
  if (!entrada || (entrada.processar_em && Date.parse(entrada.processar_em) > Date.now())) return false;
  return processarEntrada(entrada, true);
}

export async function processarDocumentosRecebidos() {
  const pilotos = medicosPilotos();
  if (!pilotos.length) return;
  const db = getServerSupabase();
  const [fila, legado] = await Promise.all([
    db.from('medico_entradas').select(SELECAO).in('user_id', pilotos).eq('canal', 'email')
      .is('tratado_em', null).lte('processar_em', new Date().toISOString())
      .order('processar_em').order('id').limit(4),
    // A versão anterior não inicializa a fila. Só recupera entradas abertas
    // sem leitura prévia; o reset já remove e bloqueia as que foram apagadas.
    db.from('medico_entradas').select(SELECAO).in('user_id', pilotos).eq('canal', 'email')
      .is('tratado_em', null).is('processar_em', null).eq('autenticacao_consultada', false)
      .is('leitura', null).order('recebido_em').order('id').limit(1),
  ]);
  if (fila.error || legado.error) throw fila.error ?? legado.error;
  for (const entrada of [...(fila.data ?? []), ...(legado.data ?? [])] as EntradaDaFila[]) {
    await processarEntrada(entrada).catch(() => console.error('[medico/documentos] falha ao registrar a conferência'));
  }
}
