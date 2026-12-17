import { getServerSupabase } from '@/lib/db/supabase';
import { REMETENTE_SEM_AUTENTICACAO, REMETENTE_SEM_AUTORIZACAO } from './revisao-remetente';
import { hojeEmBrasilia } from '@/lib/vitrine/datas';

import { casarItens, totalDosItens } from './conciliacao';
import { dadosDeExemplo } from './exemplo';
import type { z } from 'zod';
import { CONFIG_VAZIA } from './types';
import type {
  Cirurgia,
  CirurgiaPatchSchema,
  HistoricoCirurgia,
  CirurgiaSchema,
  Demonstrativo,
  DemonstrativoPatchSchema,
  DemonstrativoSchema,
  DiretoSchema,
  ContaBanco,
  Documento,
  Entrada,
  EstadoMedico,
  Indicacao,
  Hospital,
  HospitalSchema,
  ItemDemonstrativo,
  MedicoConfig,
  MovimentoBanco,
} from './types';

// Serviço da Área Médica (sub-projeto 100).
//
// Tudo passa por service-role, e o filtro `.eq('user_id')` EXPLÍCITO é o que
// segura o isolamento entre médicos. Remover o filtro vaza paciente de um
// médico para outro.

const HOSPITAL = 'id, nome, email, cnpj, razao_social, emails_demonstrativos, email_notas, email_cobrancas, email_financeiro, pedido_nota_automatico, lembrete_contador_auto, encaminhar_nota_auto, cobrar_auto, prazo_demonstrativo_fonte, cobrar_tolerancia, cobrar_intervalo, cobrar_limite, cobrar_modelo, contador_prazo, contador_intervalo, contador_limite, prazo_pagamento_dias, demonstrativo_meses, demonstrativo_dia, regua, exemplo';
const CIRURGIA =
  'id, hospital_id, data, competencia, paciente, procedimento, convenio, valor, revisao_cadastro, previsto_revisado, previsto_base_divergencia, origem, demonstrativo_id, cobrada_em, funcao, registro, atendimento, carteirinha, senha, tuss, hora, confirmar, cancelada_em, historico_agenda, cobrancas, observacao, exemplo';
const DEMONSTRATIVO =
  'id, hospital_id, referencia, recebido_em, valor_total, itens, nota_pedida_em, nota_numero, nota_emitida_em, nota_liquido, nota_enviada_em, vencimento_em, conferencia_hospitalar, contestacao_aberta, chave_fiscal, pago_em, valor_pago, recebido_alocado, ultimo_credito_em, conferencia_documental, cobertura_integral, entrada_origem_id, exemplo, tipo, pagador_nome, pagador_documento, pagador_contato';
export const CONFIG =
  'medico_nome, contador_nome, contador_email, medico_email, whatsapp_numero, chave_pix, avisos_email, avisos_whatsapp, lembretes_agenda, grupo_jid, grupo_nome, empresa_nome, empresa_cnpj, crm, especialidade, contato, banco_nome, secretaria_nome, secretaria_contato, inicio_status, inicio_em, documentos_auto, encaminhadores_documentos';
const ENTRADA = 'id, canal, remetente, assunto, texto, recebido_em, tratado_em, leitura, processar_em, anexos_guardados, contexto, remetente_verificado, autenticacao_consultada, revisao_remetente';

const num = (v: unknown): number | null => (v == null ? null : Number(v));

function cirurgiaDe(r: Record<string, unknown>): Cirurgia {
  const { historico_agenda, ...campos } = r;
  return { ...(campos as Cirurgia), previsto_base_divergencia: num(r.previsto_base_divergencia), valor: num(r.valor), cobrancas: Array.isArray(r.cobrancas) ? (r.cobrancas as string[]) : [],
    revisao_agenda: Array.isArray(historico_agenda) ? historico_agenda.length : 0,
    confirmada_na_agenda: Array.isArray(historico_agenda) && historico_agenda.at(-1)?.acao === 'confirmar' };
}

function conferenciaPublica(valor: unknown): Demonstrativo['conferencia_hospitalar'] {
  const salva = valor as Demonstrativo['conferencia_hospitalar'];
  const p = salva?.pagamento;
  const d = salva?.divergencia;
  return {
    ...(p && { pagamento: { fonte: p.fonte, marco: p.marco, data_marco: p.data_marco,
      vencimento: p.vencimento, confirmado_em: p.confirmado_em } }),
    ...(d && { divergencia: { fonte: d.fonte, motivo: d.motivo, confirmado_em: d.confirmado_em } }),
  };
}

function demonstrativoDe(r: Record<string, unknown>): Demonstrativo {
  const { medico_alocacoes, ...campos } = r;
  return {
    ...(campos as Demonstrativo),
    valor_total: Number(r.valor_total ?? 0),
    valor_pago: num(r.valor_pago),
    recebido_alocado: Number(r.recebido_alocado ?? 0),
    creditos_alocados: Array.isArray(medico_alocacoes)
      ? medico_alocacoes.filter((a) => !a.estornado_em).map((a) => ({ valor: Number(a.valor), data: a.creditado_em as string }))
      : [],
    nota_liquido: num(r.nota_liquido),
    conferencia_hospitalar: conferenciaPublica(r.conferencia_hospitalar),
    itens: Array.isArray(r.itens) ? (r.itens as ItemDemonstrativo[]) : [],
  };
}

/** Os dados do médico, sem o que depende de quem está logado (`integracoes` é preenchido pela página e pela rota). */
export async function carregarEstado(userId: string): Promise<Omit<EstadoMedico, 'integracoes' | 'automacao'>> {
  const db = getServerSupabase();
  const [config, hospitais, cirurgias, demonstrativos, entradas, revisoesRemetentes, importacoes, conta, movimentos, documentos, indicacoes, vinculosFiscais] = await Promise.all([
    db.from('medico_config').select(CONFIG).eq('user_id', userId).maybeSingle(),
    db.from('medico_hospitais').select(HOSPITAL).eq('user_id', userId).order('nome'),
    db.from('medico_cirurgias').select(CIRURGIA).eq('user_id', userId).order('data', { ascending: false }).limit(2000),
    db.from('medico_demonstrativos').select(`${DEMONSTRATIVO}, medico_alocacoes(valor, creditado_em, estornado_em)`).eq('user_id', userId).order('recebido_em', { ascending: false }).limit(500),
    db.from('medico_entradas').select(ENTRADA).eq('user_id', userId).is('tratado_em', null).order('recebido_em').limit(400),
    db.from('medico_entradas').select(ENTRADA).eq('user_id', userId).eq('canal', 'email').not('tratado_em', 'is', null)
      .or(`leitura->>motivo.in.("${REMETENTE_SEM_AUTORIZACAO}","${REMETENTE_SEM_AUTENTICACAO}"),revisao_remetente.not.is.null`)
      .order('recebido_em', { ascending: false }).limit(100),
    db.from('medico_entradas').select(ENTRADA).eq('user_id', userId).eq('canal', 'upload').order('recebido_em', { ascending: false }).limit(100),
    // Nunca seleciona o refresh token: ele só é lido em lib/medico/btg.ts.
    db.from('medico_banco').select('cnpj, conectado_em, erro').eq('user_id', userId).maybeSingle(),
    db.from('medico_movimentos').select('id, data, sentido, valor, forma, descricao, contraparte, demonstrativo_id, origem, manual_estornado_em, manual_motivo_estorno, manual_substitui, manual_confirmado_por').eq('user_id', userId).order('data', { ascending: false }).limit(300),
    db.from('medico_documentos').select('id, demonstrativo_id, tipo, nome, mime, tamanho, created_at, caminho').eq('user_id', userId).order('created_at', { ascending: false }).limit(500),
    db.from('medico_indicacoes').select('id, nome, contato, especialidade, situacao, created_at').eq('user_id', userId).order('created_at', { ascending: false }).limit(300),
    db.from('medico_nota_evidencias').select('demonstrativo_id').eq('user_id', userId).eq('modo', 'independente').order('criada_em', { ascending: false }).limit(500),
  ]);
  for (const r of [config, hospitais, cirurgias, demonstrativos, entradas, revisoesRemetentes, importacoes, conta, movimentos, documentos, indicacoes, vinculosFiscais]) {
    if (r.error) throw new Error(`[medico] leitura falhou: ${r.error.message}`);
  }
  const validadas = new Set((vinculosFiscais.data ?? []).map((r) => r.demonstrativo_id));
  return {
    config: { ...CONFIG_VAZIA, ...((config.data as Partial<MedicoConfig> | null) ?? {}) },
    hospitais: (hospitais.data ?? []) as Hospital[],
    cirurgias: (cirurgias.data ?? []).map(cirurgiaDe),
    demonstrativos: (demonstrativos.data ?? []).map((r) => ({ ...demonstrativoDe(r), fiscal_validada: validadas.has(r.id) })),
    entradas: (entradas.data ?? []) as Entrada[],
    revisoes_remetentes: (revisoesRemetentes.data ?? []) as Entrada[],
    importacoes: (importacoes.data ?? []) as Entrada[],
    conta: (conta.data as ContaBanco | null) ?? null,
    documentos: (documentos.data ?? []).map(({ caminho, ...documento }) => ({
      ...documento as Documento,
      origem: caminho.startsWith(`${userId}/inbound/`) ? 'inbound' : 'avulso',
    })),
    indicacoes: (indicacoes.data ?? []) as Indicacao[],
    movimentos: (movimentos.data ?? []).map((m) => ({ ...(m as MovimentoBanco), valor: Number(m.valor) })),
  };
}

export async function salvarConfig(userId: string, config: Partial<MedicoConfig>): Promise<boolean> {
  const { error } = await getServerSupabase()
    .from('medico_config')
    .upsert({ user_id: userId, ...config, updated_at: new Date().toISOString() });
  return !error;
}

// ---------------------------------------------------------------------------
// Caixa de entrada: o que chegou sozinho e espera a conferência do médico.

export async function registrarEntrada(
  userId: string,
  e: { canal: 'whatsapp' | 'email'; origem_id: string; remetente: string; assunto?: string; texto: string; recebido_em?: string; tratado_em?: string; anexos_resend?: import('@/lib/email/inbound').InboundAttachmentMeta[]; processar_em?: string | null; remetente_verificado?: string | null; cabecalhos?: Record<string, string> },
): Promise<boolean> {
  const db = getServerSupabase();
  // O trigger classifica atomicamente entradas recebidas durante um reset e
  // ignora retries que já constam nos tombstones da geração anterior.
  const { error } = await db
    .from('medico_entradas')
    .upsert(
      {
        user_id: userId,
        canal: e.canal,
        origem_id: e.origem_id.slice(0, 200),
        remetente: e.remetente.slice(0, 200),
        assunto: (e.assunto ?? '').slice(0, 300),
        texto: e.texto.slice(0, 60_000),
        ...(e.recebido_em ? { recebido_em: e.recebido_em } : {}),
        ...(e.tratado_em ? { tratado_em: e.tratado_em } : {}),
        ...(e.processar_em ? { processar_em: e.processar_em } : {}),
        ...(e.anexos_resend ? { anexos_resend: e.anexos_resend } : {}),
        ...(e.remetente_verificado !== undefined ? { remetente_verificado: e.remetente_verificado, autenticacao_consultada: true } : {}),
        ...(e.cabecalhos && Object.keys(e.cabecalhos).length ? { cabecalhos_medicos: e.cabecalhos } : {}),
      },
      { onConflict: 'user_id,canal,origem_id', ignoreDuplicates: true },
    );
  if (error) console.error('[medico] registrar entrada falhou:', error.code);
  return !error;
}

export async function marcarEntradasTratadas(userId: string, ids: string[]): Promise<boolean> {
  if (ids.length === 0) return true;
  const { error } = await getServerSupabase()
    .from('medico_entradas')
    .update({ tratado_em: new Date().toISOString() })
    .eq('user_id', userId)
    .in('canal', ['email', 'whatsapp'])
    .in('id', ids);
  return !error;
}

/**
 * Cobrança direta (anestesista, particular): o paciente paga na hora. Grava a
 * cirurgia e o recebimento já ligados, com os dados de quem paga (o tomador
 * da nota).
 */
export async function criarDireto(userId: string, input: z.infer<typeof DiretoSchema>): Promise<string> {
  const { data, error } = await getServerSupabase().rpc('cadastrar_cobranca_direta_medica', { p_user_id: userId, p_item: input });
  if (error?.code === 'P0001') throw new RegraMedica('Já existe uma cirurgia semelhante. Confira o registro antes de cadastrar a cobrança.');
  if (error?.code === '22023') throw new RegraMedica('Confira o hospital e os dados da cirurgia.');
  if (error || !data) throw new Error(`[medico] gravar cobrança direta falhou: ${error?.message}`);
  return data as string;
}

export async function criarHospital(userId: string, h: z.infer<typeof HospitalSchema>): Promise<Hospital | null> {
  const { data, error } = await getServerSupabase()
    .from('medico_hospitais')
    .insert({ user_id: userId, ...h })
    .select(HOSPITAL)
    .single();
  if (error?.code === 'P0001' || error?.code === '23505') throw new RegraMedica('Hospital já cadastrado. Atualize o cadastro existente ou confira o CNPJ.');
  return error ? null : (data as Hospital);
}

export async function atualizarHospital(userId: string, id: string, h: Partial<z.infer<typeof HospitalSchema>>): Promise<boolean> {
  const { error } = await getServerSupabase().from('medico_hospitais').update(h).eq('user_id', userId).eq('id', id);
  if (error?.code === 'P0001' || error?.code === '23505') throw new RegraMedica('Já existe um cadastro com esse nome ou CNPJ.');
  return !error;
}

/** Erro que a rota mostra ao médico como está. */
export class RegraMedica extends Error {}

export async function criarCirurgias(userId: string, lista: z.infer<typeof CirurgiaSchema>[]): Promise<Cirurgia[]> {
  const { data, error } = await getServerSupabase()
    .rpc('cadastrar_cirurgias_medicas', { p_user_id: userId, p_linhas: lista });
  if (error?.message === 'conflito_importacao_cirurgia') throw new RegraMedica('Os dados divergem da cirurgia existente. Confira a guia, o procedimento e o previsto antes de salvar.');
  if (error?.code === 'P0001') throw new RegraMedica('Já existe uma cirurgia semelhante. Confira a lista e informe uma guia, horário ou outro identificador se forem atos distintos.');
  if (error?.code === '22023') throw new RegraMedica('Confira o hospital e os dados de cada cirurgia.');
  if (error) throw new Error(`[medico] gravar cirurgias falhou: ${error.message}`);
  return (data ?? []).map(cirurgiaDe);
}

export async function atualizarCirurgia(userId: string, id: string, patch: z.infer<typeof CirurgiaPatchSchema>): Promise<boolean> {
  const { acao = 'editar', revisao_cadastro, ...campos } = patch;
  if (acao !== 'editar_cadastro') return gerenciarCirurgia(userId, id, acao, campos);
  const { revisao_agenda: _agenda, ...cadastro } = campos;
  void _agenda;
  const { error } = await getServerSupabase().rpc('editar_cadastro_cirurgia_medica', {
    p_user_id: userId, p_id: id, p_revisao: revisao_cadastro, p_campos: cadastro,
  });
  if (!error) return true;
  const mensagens: Record<string, string> = {
    cirurgia_inexistente: 'Cirurgia não encontrada.',
    cirurgia_atualizada: 'A cirurgia foi atualizada em outra ação. Reabra o cadastro para continuar.',
    identidade_exige_conferencia: 'Alterações na identificação de uma cirurgia com vínculos exigem conferência.',
    cirurgia_duplicada: 'Já existe uma cirurgia semelhante. Confira o cadastro antes de salvar.',
    campos_invalidos: 'Confira o hospital, a data e os honorários.',
  };
  if (mensagens[error.message]) throw new RegraMedica(mensagens[error.message]);
  return false;
}

export async function historicoDaCirurgia(userId: string, id: string): Promise<HistoricoCirurgia[] | null> {
  const { data, error } = await getServerSupabase().from('medico_cirurgias').select('historico_cadastro')
    .eq('user_id', userId).eq('id', id).maybeSingle();
  if (error) throw new Error('Não foi possível consultar o histórico da cirurgia.');
  return data ? data.historico_cadastro as HistoricoCirurgia[] : null;
}

async function gerenciarCirurgia(userId: string, id: string, acao: string, campos: object = {}): Promise<boolean> {
  const { error } = await getServerSupabase().rpc('gerenciar_agenda_medica', {
    p_user_id: userId, p_id: id, p_acao: acao, p_campos: campos,
  });
  const mensagens: Record<string, string> = {
    cirurgia_inexistente: 'Cirurgia não encontrada.',
    confirmacao_indisponivel: 'Só é possível confirmar uma cirurgia na data marcada ou depois, se ela estiver ativa.',
    cirurgia_com_vinculos: 'Há vínculos financeiros ou documentais. Preserve a cirurgia e revise esses vínculos antes de alterá-la.',
    cirurgia_ja_realizada: 'Uma cirurgia já realizada não pode ser alterada pela Agenda.',
    remarcacao_no_passado: 'Escolha a data de hoje ou uma data futura para remarcar.',
    hospital_invalido: 'Escolha um hospital cadastrado.',
    cirurgia_duplicada: 'Já existe uma cirurgia semelhante para esses dados. Confira a Agenda.',
    cirurgia_atualizada: 'Esta cirurgia foi alterada em outra ação. Atualize a página antes de tentar novamente.',
    cirurgia_nao_cancelada: 'Somente uma cirurgia cancelada pode ser reativada.',
  };
  if (error?.code === 'P0001') throw new RegraMedica(mensagens[error.message] ?? 'Confira os dados da cirurgia.');
  return !error;
}

/**
 * Grava o demonstrativo e faz o cruzamento com as cirurgias do médico:
 * cada linha que casa marca a cirurgia como autorizada para faturamento.
 * Cirurgias ausentes só são incluídas com `criar_faltantes`.
 */
export async function criarDemonstrativo(
  userId: string,
  input: z.infer<typeof DemonstrativoSchema>,
): Promise<{ id: string; casadas: number; criadas: number; cobradas_pagas: number; cobradas_pendentes: number }> {
  const hoje = hojeEmBrasilia();
  if (input.itens.some((item) => item.data > hoje)) throw new RegraMedica('Confira o demonstrativo. Ele contém procedimentos com data futura.');
  const db = getServerSupabase();
  const { data: novo, error } = await db.rpc('confirmar_demonstrativo_medico', {
    p_user_id: userId, p_hospital_id: input.hospital_id, p_entrada_id: input.entrada_id ?? null,
    p_referencia: input.referencia, p_recebido_em: input.recebido_em,
    p_total: input.valor_total ?? totalDosItens(input.itens), p_itens: input.itens, p_criar_faltantes: input.criar_faltantes,
  });
  if (error?.message === 'demonstrativo_duplicado') throw new RegraMedica('Demonstrativo duplicado. Os itens já foram registrados.');
  if (error?.message === 'cirurgia_nao_realizada') throw new RegraMedica('Confirme na Agenda a realização das cirurgias correspondentes antes de conciliá-las.');
  if (error?.message === 'cobranca_demonstrativo_em_despacho') throw new RegraMedica('A solicitação de demonstrativo está em envio. Tente conciliar novamente após a conclusão.');
  if (error?.code === 'P0001') throw new RegraMedica('Há procedimentos ambíguos ou já conciliados. Confira a guia, os dados da cirurgia e o histórico.');
  if (error?.code === '22023') throw new RegraMedica('Confira os valores individuais e o total autorizado do demonstrativo.');
  if (error || !novo) throw new Error(`[medico] gravar demonstrativo falhou: ${error?.message}`);
  return novo as Awaited<ReturnType<typeof criarDemonstrativo>>;
}

export async function atualizarDemonstrativo(
  userId: string,
  id: string,
  patch: z.infer<typeof DemonstrativoPatchSchema>,
): Promise<boolean> {
  const db = getServerSupabase();
  if (patch.confirmacao_hospitalar) {
    if (Object.keys(patch).length !== 1) throw new RegraMedica('Salve a conferência em uma ação separada.');
    const { data, error } = await db.rpc('confirmar_condicao_hospitalar_medica', {
      p_user_id: userId, p_id: id, p_confirmacao: patch.confirmacao_hospitalar,
    });
    if (error || !data) throw new RegraMedica('Confira a fonte, o e-mail autorizado e os registros fiscais. Operações em despacho precisam terminar antes da conferência.');
    return true;
  }
  const { error } = await db.from('medico_demonstrativos').update(patch).eq('user_id', userId).eq('id', id);
  if (error?.code === 'P0001') throw new RegraMedica('Revise as alocações bancárias antes de alterar os valores da nota.');
  return !error;
}

const TABELA = {
  hospitais: 'medico_hospitais',
  cirurgias: 'medico_cirurgias',
  demonstrativos: 'medico_demonstrativos',
} as const;
export type Recurso = keyof typeof TABELA;
export const RECURSOS = Object.keys(TABELA) as Recurso[];

export async function apagar(userId: string, recurso: Recurso, id: string, revisao?: number): Promise<boolean> {
  if (recurso === 'cirurgias') return gerenciarCirurgia(userId, id, 'excluir', { revisao_agenda: revisao });
  const db = getServerSupabase();
  if (recurso === 'demonstrativos') {
    const alocacoes = await db.from('medico_alocacoes').select('id').eq('user_id', userId).eq('demonstrativo_id', id).limit(1);
    if (alocacoes.error || alocacoes.data?.length) return false;
  }
  const { error } = await db.from(TABELA[recurso]).delete().eq('user_id', userId).eq('id', id);
  if (error?.message === 'cirurgia_com_vinculos' || error?.message === 'cirurgia_exclusao_protegida') {
    throw new RegraMedica('Este cadastro tem cirurgias vinculadas. Preserve o registro e confira o histórico.');
  }
  return !error;
}

// ---------------------------------------------------------------------------
// Dados de exemplo: gravados na conta de quem pediu, marcados `exemplo`, para
// a apresentação. Apagar o exemplo não toca em dado real.

export async function apagarExemplo(userId: string): Promise<void> {
  // Os hospitais de exemplo levam junto cirurgias e demonstrativos (cascade).
  await getServerSupabase().from('medico_hospitais').delete().eq('user_id', userId).eq('exemplo', true);
}

export async function carregarExemplo(userId: string, hoje: string): Promise<void> {
  await apagarExemplo(userId);
  const db = getServerSupabase();
  const ex = dadosDeExemplo(hoje);

  const { data: hospitais, error } = await db
    .from('medico_hospitais')
    .insert(ex.hospitais.map((h) => ({ user_id: userId, exemplo: true, nome: h.nome, email: h.email, prazo_pagamento_dias: h.prazo })))
    .select('id, nome');
  if (error || !hospitais) throw new Error(`[medico] exemplo falhou: ${error?.message}`);
  const idDe = (chave: string) => hospitais.find((h) => h.nome === ex.hospitais.find((x) => x.chave === chave)!.nome)!.id as string;

  const { data: cirurgias, error: erroC } = await db
    .from('medico_cirurgias')
    .insert(
      ex.cirurgias.map((c) => ({
        user_id: userId,
        exemplo: true,
        hospital_id: idDe(c.hospital),
        data: c.data,
        competencia: c.competencia,
        paciente: c.paciente,
        procedimento: c.procedimento,
        convenio: c.convenio,
        valor: c.valor,
        origem: 'whatsapp',
        funcao: c.funcao,
        cobrancas: c.cobrancas,
        cobrada_em: c.cobrancas.at(-1) ?? null,
      })),
    )
    .select(CIRURGIA);
  if (erroC || !cirurgias) throw new Error(`[medico] exemplo falhou: ${erroC?.message}`);
  let abertas = cirurgias.map(cirurgiaDe);

  for (const d of ex.demonstrativos) {
    const hospital_id = idDe(d.hospital);
    const itens = casarItens(d.itens, abertas, hospital_id, hoje);
    const { data: novo } = await db
      .from('medico_demonstrativos')
      .insert({
        user_id: userId,
        exemplo: true,
        hospital_id,
        referencia: d.referencia,
        cobertura_integral: d.cobertura_integral,
        recebido_em: d.recebido_em,
        valor_total: totalDosItens(d.itens),
        itens,
        nota_pedida_em: d.nota_pedida_em,
        nota_numero: d.nota_numero,
        nota_emitida_em: d.nota_emitida_em,
        nota_enviada_em: d.nota_enviada_em,
        pago_em: d.pago_em,
        valor_pago: d.valor_pago,
      })
      .select('id')
      .single();
    if (!novo) continue;
    const ids = itens.filter((i) => i.cirurgia_id).map((i) => i.cirurgia_id!) as string[];
    if (ids.length > 0) {
      await db.from('medico_cirurgias').update({ demonstrativo_id: novo.id }).eq('user_id', userId).in('id', ids);
      abertas = abertas.map((c) => (ids.includes(c.id) ? { ...c, demonstrativo_id: novo.id as string } : c));
    }
  }

  const { data: config } = await db.from('medico_config').select('user_id').eq('user_id', userId).maybeSingle();
  if (!config) await salvarConfig(userId, ex.config);
}

/** Registra que estas cirurgias entraram numa cobrança hoje (uma data por dia, sem repetir). */
export async function registrarCobranca(userId: string, cirurgias: Cirurgia[], hoje: string): Promise<number> {
  const db = getServerSupabase();
  const { data, error } = await db.from('medico_cirurgias')
    .update({ cobrada_em: hoje })
    .eq('user_id', userId).in('id', cirurgias.map((c) => c.id))
    .lte('data', hoje).eq('confirmar', false).is('cancelada_em', null).is('demonstrativo_id', null)
    .select('id');
  if (error) throw new RegraMedica('Não foi possível registrar a cobrança das cirurgias pendentes.');
  return data.length;
}

/** Um demonstrativo do usuário, com o hospital. Null se não é dele. */
export async function demonstrativoDoUsuario(userId: string, id: string): Promise<{ d: Demonstrativo; hospital: Hospital } | null> {
  const db = getServerSupabase();
  const { data } = await db.from('medico_demonstrativos').select(DEMONSTRATIVO).eq('user_id', userId).eq('id', id).maybeSingle();
  if (!data) return null;
  const d = demonstrativoDe(data);
  const { data: h } = await db.from('medico_hospitais').select(HOSPITAL).eq('user_id', userId).eq('id', d.hospital_id).maybeSingle();
  return h ? { d, hospital: h as Hospital } : null;
}
