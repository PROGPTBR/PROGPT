import { z } from 'zod';
import { formatarCnpj, normalizarCnpj } from '@/lib/validators/cnpj';
import { AVISO_CNPJ_INVALIDO, cnpjPreenchidoInvalido } from './identificacao-fiscal';
import { dataDocumento, pacienteValido, procedimentoValido, type LeituraDocumento, type TipoEntrada } from './documento-leitura';

// Tipos da Área Médica (sub-projeto 100).

export type MedicoConfig = {
  medico_nome: string;
  contador_nome: string;
  contador_email: string;
  /** Para onde vão as respostas dos e-mails enviados em nome do médico, e os avisos. */
  medico_email: string;
  /** WhatsApp que recebe os avisos diários. */
  whatsapp_numero: string;
  chave_pix: string;
  avisos_email: boolean;
  avisos_whatsapp: boolean;
  /** Lembrete, na véspera, das cirurgias marcadas para o dia seguinte. */
  lembretes_agenda: boolean;
  /** Grupo de WhatsApp de onde o sistema lê as cirurgias. */
  grupo_jid: string;
  grupo_nome: string;
  /** Cabeçalho da planilha de pendências que o hospital exige. */
  empresa_nome: string;
  empresa_cnpj: string;
  crm: string;
  especialidade: string;
  contato: string;
  /** Respostas do formulário de início (sub-projeto 117). */
  banco_nome: string;
  secretaria_nome: string;
  secretaria_contato: string;
  inicio_status: '' | 'respondido' | 'pulado';
  inicio_em: string | null;
  documentos_auto: boolean;
  encaminhadores_documentos: string[];
};

export const CONFIG_VAZIA: MedicoConfig = {
  medico_nome: '',
  contador_nome: '',
  contador_email: '',
  medico_email: '',
  whatsapp_numero: '',
  chave_pix: '',
  avisos_email: true,
  avisos_whatsapp: true,
  lembretes_agenda: true,
  grupo_jid: '',
  grupo_nome: '',
  empresa_nome: '',
  empresa_cnpj: '',
  crm: '',
  especialidade: '',
  contato: '',
  banco_nome: '',
  secretaria_nome: '',
  secretaria_contato: '',
  inicio_status: '',
  inicio_em: null,
  documentos_auto: false,
  encaminhadores_documentos: [],
};

/** Papel do médico na cirurgia, como o hospital pede na planilha de pendências. */
export const FUNCOES = ['Cirurgião', '1º Auxiliar', '2º Auxiliar', '3º Auxiliar', 'Anestesista', 'Instrumentador'] as const;

/** O que chegou sozinho (grupo de WhatsApp, e-mail encaminhado) e espera conferência. */
export type Entrada = {
  id: string;
  canal: 'whatsapp' | 'email' | 'upload';
  remetente: string;
  assunto: string;
  texto: string;
  recebido_em: string;
  remetente_verificado?: string | null;
  autenticacao_consultada?: boolean;
  revisao_remetente?: { acao: 'autorizar' | 'reprocessar'; em: string; hospital_id: string; remetente: string; tratado_em_anterior: string | null }[] | null;
  tratado_em?: string | null;
  leitura?: LeituraDocumento | null;
  processar_em?: string | null;
  anexos_guardados?: { id: string; nome: string; tipo: TipoEntrada }[];
  contexto?: {
    tipo: 'cirurgias' | 'demonstrativo';
    hospital_id: string;
    competencia: string;
    observacoes?: string;
  } | null;
};

/** O que o servidor tem ligado, para a tela mostrar só o que funciona. */
export type Integracoes = {
  whatsapp: boolean;
  whatsapp_agenda?: boolean;
  email_envio: boolean;
  /** Endereço para onde o médico encaminha os e-mails do hospital; null se o recebimento está desligado. */
  email_entrada: string | null;
  super_admin: boolean;
  /** A ligação com o BTG está liberada no servidor (aplicativo cadastrado no banco). */
  btg: boolean;
  /** Já chegou ao menos um e-mail no endereço de entrada (o encaminhamento funciona). */
  email_recebido?: boolean;
  email_estado?: 'nao_configurado' | 'configuracao_pendente' | 'aguardando' | 'operacional' | 'falha_autenticacao' | 'falha_processamento';
  faturamento_auto?: boolean;
  validacao_fiscal?: boolean;
  prontidao?: {
    documentos: boolean;
    verificador: boolean;
    contador: boolean;
  };
  cobranca_auto?: boolean;
};

/** Um crédito ou débito que o banco avisou. */
export type MovimentoBanco = {
  id: string;
  data: string;
  sentido: 'entrada' | 'saida';
  valor: number;
  forma: string;
  descricao: string;
  contraparte: string;
  demonstrativo_id: string | null;
  origem?: string;
  manual_estornado_em?: string | null;
  manual_motivo_estorno?: string | null;
  manual_substitui?: string | null;
  manual_confirmado_por?: string | null;
};

/** Documento guardado pelo médico. O caminho do arquivo fica só no servidor. */
export const TIPOS_DE_DOCUMENTO = ['nota', 'demonstrativo', 'comprovante', 'pendencias', 'modelo_pendencias', 'cirurgias', 'extrato', 'outro'] as const;
export type TipoDeDocumento = (typeof TIPOS_DE_DOCUMENTO)[number];
export const TIPO_DE_DOCUMENTO_LABEL: Record<TipoDeDocumento, string> = {
  nota: 'Nota fiscal',
  demonstrativo: 'Demonstrativo do hospital',
  comprovante: 'Comprovante de pagamento',
  pendencias: 'Planilha de pendências',
  modelo_pendencias: 'Modelo de planilha do hospital',
  cirurgias: 'Planilha de cirurgias do mês',
  extrato: 'Extrato bancário',
  outro: 'Outro documento',
};
export type Documento = {
  origem?: 'avulso' | 'inbound';
  id: string;
  demonstrativo_id: string | null;
  tipo: TipoDeDocumento;
  nome: string;
  mime: string;
  tamanho: number;
  created_at: string;
};

/** Colega indicado pelo médico. */
export type Indicacao = { id: string; nome: string; contato: string; especialidade: string; situacao: string; created_at: string };

export type ContaBanco = { cnpj: string; conectado_em: string; erro: string };

export type AutomationState = 'ativa' | 'inativa' | 'pausada' | 'executando' | 'erro' | 'incompleta' | 'desativada_servidor' | 'indisponivel_conta';

export type AutomationFlow = {
  id: string;
  nome: string;
  descricao: string;
  operacional: boolean;
  dependencia: string | null;
  /** Onde o médico resolve a pendência. */
  destino?: DestinoDaAutomacao | null;
};

export type DestinoDaAutomacao = 'cadastros' | 'integracoes' | 'banco';

export type AutomationActivity = {
  id: string;
  execucao_id: string;
  automacao: string;
  descricao: string;
  resultado: string;
  status: 'sucesso' | 'atencao' | 'indisponivel' | 'erro';
  created_at: string;
};

export type EventoFinanceiro = {
  demonstrativo_id: string | null;
  cirurgias_cobranca: string[] | null;
  acao: string;
  status: string;
  enviado_em: string | null;
  rodada: number;
  suspensa_em: string | null;
  retomada_em: string | null;
};

export type AutomationOverview = {
  eventos_financeiros?: EventoFinanceiro[];
  financeiro?: { id: string; nome: string; habilitada: boolean; operacional: boolean; situacao: string; ultimo_envio: string | null }[];
  status: AutomationState;
  agendador_disponivel: boolean;
  proxima_execucao_em: string | null;
  ultima_execucao_em: string | null;
  ultimo_resultado: 'sucesso' | 'erro' | null;
  ultimo_resumo: Record<string, number>;
  ultimo_erro: string;
  fluxos: AutomationFlow[];
  historico: AutomationActivity[];
};

export const AUTOMACAO_VAZIA: AutomationOverview = {
  status: 'incompleta',
  agendador_disponivel: false,
  proxima_execucao_em: null,
  ultima_execucao_em: null,
  ultimo_resultado: null,
  ultimo_resumo: {},
  ultimo_erro: '',
  fluxos: [],
  historico: [],
};

export type Hospital = {
  id: string;
  nome: string;
  email: string;
  cnpj?: string;
  razao_social?: string;
  emails_demonstrativos?: string[];
  email_notas?: string;
  email_cobrancas?: string;
  email_financeiro?: string;
  pedido_nota_automatico?: boolean;
  lembrete_contador_auto?: boolean;
  encaminhar_nota_auto?: boolean;
  cobrar_auto?: boolean;
  prazo_demonstrativo_fonte?: string;
  cobrar_tolerancia?: number;
  cobrar_intervalo?: number;
  cobrar_limite?: number;
  cobrar_modelo?: string;
  contador_prazo?: number;
  contador_intervalo?: number;
  contador_limite?: number;
  prazo_pagamento_dias: number;
  /** O demonstrativo de um mês chega até o dia `demonstrativo_dia` do `demonstrativo_meses`º mês seguinte. */
  demonstrativo_meses?: number;
  demonstrativo_dia?: number;
  /** Régua de cobrança: dias de espera antes de cada envio da planilha de pendências (ver lib/medico/regua.ts). */
  regua?: number[];
  exemplo: boolean;
};

export type HistoricoCirurgia = {
  em: string;
  origem: 'edicao' | 'colar' | 'upload';
  antes: Record<string, string | number | null>;
  depois: Record<string, string | number | null>;
  impacto: string;
};

export type Cirurgia = {
  revisao_cadastro?: number;
  previsto_revisado?: boolean;
  previsto_base_divergencia?: number | null;
  id: string;
  hospital_id: string;
  data: string; // AAAA-MM-DD
  competencia?: string;
  paciente: string;
  procedimento: string;
  convenio: string;
  valor: number | null;
  origem: 'manual' | 'whatsapp' | 'demonstrativo' | 'upload' | 'email';
  demonstrativo_id: string | null;
  cobrada_em: string | null;
  /** Papel na cirurgia (cirurgião, 1º auxiliar...) e o número de registro da descrição cirúrgica. */
  funcao: string;
  registro: string;
  /** Hora marcada (HH:MM), para a agenda. Vazio quando não foi informada. */
  hora: string;
  /** Marcada pela agenda e ainda sem a confirmação de que aconteceu. */
  confirmar?: boolean;
  cancelada_em?: string | null;
  revisao_agenda?: number;
  confirmada_na_agenda?: boolean;
  /** Datas em que a cirurgia foi cobrada do hospital (uma por planilha enviada). */
  cobrancas: string[];
  /** Planilha de sobreaviso (sub-projeto 118): o que o hospital cruza para pagar. */
  atendimento?: string;
  carteirinha?: string;
  senha?: string;
  tuss?: string;
  observacao: string;
  exemplo: boolean;
};

/** Uma linha do demonstrativo do hospital. */
export type ItemDemonstrativo = {
  data: string | null;
  paciente: string;
  procedimento: string;
  convenio: string;
  valor: number | null;
  registro?: string;
  /** Cirurgia da lista do médico que esta linha paga (null = não encontrada). */
  cirurgia_id: string | null;
};

export type Demonstrativo = {
  entrada_origem_id?: string | null;
  conferencia_documental?: boolean;
  cobertura_integral?: boolean;
  id: string;
  hospital_id: string;
  referencia: string;
  recebido_em: string;
  valor_total: number;
  itens: ItemDemonstrativo[];
  nota_pedida_em: string | null;
  nota_numero: string;
  nota_emitida_em: string | null;
  nota_enviada_em: string | null;
  vencimento_em?: string | null;
  conferencia_hospitalar?: {
    pagamento?: { fonte: string; marco: string; data_marco: string; vencimento: string; confirmado_em: string };
    divergencia?: { fonte: string; motivo: 'valor' | 'glosa' | 'parcial' | 'procedimento'; confirmado_em: string };
  };
  contestacao_aberta?: boolean;
  chave_fiscal?: string | null;
  fiscal_validada?: boolean;
  /** Valor líquido da nota depois das retenções (IRRF, PIS/COFINS/CSLL, ISS): é o que cai na conta. */
  nota_liquido?: number | null;
  pago_em: string | null;
  valor_pago: number | null;
  recebido_alocado?: number;
  ultimo_credito_em?: string | null;
  creditos_alocados?: { valor: number; data: string }[];
  exemplo: boolean;
  /** 'direto': o paciente paga na hora (anestesista, particular). */
  tipo: 'hospital' | 'direto';
  pagador_nome: string;
  pagador_documento: string;
  pagador_contato: string;
};

export type EstadoMedico = {
  config: MedicoConfig;
  hospitais: Hospital[];
  cirurgias: Cirurgia[];
  demonstrativos: Demonstrativo[];
  entradas: Entrada[];
  revisoes_remetentes?: Entrada[];
  /** Uploads diretos recentes, inclusive os já processados. */
  importacoes?: Entrada[];
  /** Conta ligada ao banco (null se não ligou) e os últimos movimentos. */
  conta: ContaBanco | null;
  movimentos: MovimentoBanco[];
  documentos: Documento[];
  indicacoes: Indicacao[];
  integracoes: Integracoes;
  automacao: AutomationOverview;
};

const dia = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => dataDocumento(s) === s);
const texto = (max: number) => z.string().trim().max(max);
const cnpjMedico = z.string().trim().refine((cnpj) => !cnpjPreenchidoInvalido(cnpj), AVISO_CNPJ_INVALIDO);

export const ConfigSchema = z.object({
  documentos_auto: z.boolean().optional(),
  encaminhadores_documentos: z.array(z.string().trim().toLowerCase().max(254).email()).max(10)
    .transform((emails) => [...new Set(emails)]).optional(),
  medico_nome: texto(120).default(''),
  contador_nome: texto(120).default(''),
  contador_email: texto(200).default(''),
  medico_email: texto(200).default(''),
  whatsapp_numero: texto(30).default(''),
  chave_pix: texto(140).default(''),
  avisos_email: z.boolean().default(true),
  avisos_whatsapp: z.boolean().default(true),
  lembretes_agenda: z.boolean().default(true),
  empresa_nome: texto(160).default(''),
  empresa_cnpj: cnpjMedico.transform(formatarCnpj).default(''),
  crm: texto(30).default(''),
  especialidade: texto(80).default(''),
  contato: texto(60).default(''),
  banco_nome: texto(60).default(''),
  secretaria_nome: texto(120).default(''),
  secretaria_contato: texto(60).default(''),
});

/** Cobrança direta: o paciente paga na hora e a nota sai na hora. */
export const DiretoSchema = z.object({
  hospital_id: z.string().uuid(),
  data: dia,
  paciente: texto(120).refine(pacienteValido),
  procedimento: texto(200).default(''),
  valor: z.number().positive().max(10_000_000),
  pagador_nome: texto(160).default(''),
  pagador_documento: texto(20).default(''),
  pagador_contato: texto(60).default(''),
  /** Já manda o e-mail ao contador pedindo a nota. */
  pedir_nota: z.boolean().default(true),
});

export const HospitalSchema = z.object({
  nome: texto(120).min(2),
  email: texto(200).default(''),
  cnpj: cnpjMedico.transform((cnpj) => normalizarCnpj(cnpj) ?? '').optional(),
  razao_social: texto(200).optional(),
  emails_demonstrativos: z.array(z.string().trim().toLowerCase().email().max(254)).max(10).optional(),
  email_notas: z.string().trim().toLowerCase().email().max(254).or(z.literal('')).optional(),
  email_cobrancas: z.string().trim().toLowerCase().email().max(254).or(z.literal('')).optional(),
  email_financeiro: z.string().trim().toLowerCase().email().max(254).or(z.literal('')).optional(),
  pedido_nota_automatico: z.boolean().optional(),
  lembrete_contador_auto: z.boolean().optional(),
  encaminhar_nota_auto: z.boolean().optional(),
  cobrar_auto: z.boolean().optional(),
  prazo_demonstrativo_fonte: texto(240).optional(),
  cobrar_tolerancia: z.number().int().min(1).max(60).optional(),
  cobrar_intervalo: z.number().int().min(1).max(90).optional(),
  cobrar_limite: z.number().int().min(1).max(10).optional(),
  cobrar_modelo: texto(2000).optional(),
  contador_prazo: z.number().int().min(1).max(60).optional(),
  contador_intervalo: z.number().int().min(1).max(90).optional(),
  contador_limite: z.number().int().min(0).max(10).optional(),
  prazo_pagamento_dias: z.number().int().min(0).max(365).default(30),
  demonstrativo_meses: z.number().int().min(1).max(6).default(2),
  demonstrativo_dia: z.number().int().min(1).max(28).default(10),
  regua: z.array(z.number().int().min(0).max(365)).min(1).max(8).default([0, 15, 30]),
});

export const CirurgiaSchema = z.object({
  hospital_id: z.string().uuid(),
  data: dia,
  competencia: texto(120).optional(),
  paciente: texto(120).refine(pacienteValido),
  procedimento: texto(200).default(''),
  convenio: texto(120).default(''),
  valor: z.number().min(0).max(10_000_000).nullable().default(null),
  origem: z.enum(['manual', 'whatsapp', 'demonstrativo']).default('manual'),
  funcao: texto(40).default(''),
  registro: texto(60).default(''),
  atendimento: texto(40).default(''),
  carteirinha: texto(40).default(''),
  senha: texto(40).default(''),
  tuss: texto(200).default(''),
  hora: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).or(z.literal('')).default(''),
  confirmar: z.boolean().default(false),
  observacao: texto(500).default(''),
});

export const CirurgiasSchema = z.object({ cirurgias: z.array(CirurgiaSchema).min(1).max(200) });

export const CirurgiaPatchSchema = CirurgiaSchema.omit({ origem: true, confirmar: true })
  .partial()
  .extend({ acao: z.enum(['confirmar', 'cancelar', 'editar', 'reativar', 'desfazer_confirmacao', 'editar_cadastro']).optional(), revisao_agenda: z.number().int().nonnegative().optional(), revisao_cadastro: z.number().int().nonnegative().optional() })
  .strict();

export const ItemDemonstrativoSchema = z.object({
  data: dia,
  paciente: texto(120).refine(pacienteValido),
  procedimento: texto(200).refine(procedimentoValido),
  convenio: texto(120).default(''),
  registro: texto(60).optional(),
  valor: z.number().min(0).max(10_000_000),
});

export const DemonstrativoSchema = z.object({
  entrada_id: z.string().uuid().optional(),
  hospital_id: z.string().uuid(),
  referencia: texto(120).default(''),
  recebido_em: dia,
  valor_total: z.number().min(0).max(100_000_000).nullable().default(null),
  itens: z.array(ItemDemonstrativoSchema).min(1).max(300),
  /** Inclui procedimentos autorizados fora da lista somente mediante escolha explícita. */
  criar_faltantes: z.boolean().default(false),
});

export const DemonstrativoPatchSchema = z.object({
  confirmacao_hospitalar: z.union([
    z.object({ tipo: z.enum(['pagamento', 'divergencia']), revogar: z.literal(true) }).strict(),
    z.object({ tipo: z.literal('pagamento'), fonte: texto(240).min(3),
      marco: z.enum(['envio', 'aceite', 'protocolo', 'outro']), data_marco: dia, vencimento: dia }).strict(),
    z.object({ tipo: z.literal('divergencia'), fonte: texto(240).min(3),
      motivo: z.enum(['valor', 'glosa', 'parcial', 'procedimento']) }).strict(),
  ]).optional(),
  cobertura_integral: z.boolean().optional(),
  referencia: texto(120).optional(),
  nota_pedida_em: dia.nullable().optional(),
  nota_numero: texto(60).optional(),
  nota_emitida_em: dia.nullable().optional(),
  nota_liquido: z.number().min(0).max(100_000_000).nullable().optional(),
  nota_enviada_em: dia.nullable().optional(),
  pago_em: dia.nullable().optional(),
  contestacao_aberta: z.boolean().optional(),
  valor_pago: z.number().min(0).max(100_000_000).nullable().optional(),
});

export const IndicacoesSchema = z.object({
  indicacoes: z.array(z.object({ nome: texto(120).min(2), contato: texto(120).min(5), especialidade: texto(80).default('') })).min(1).max(200),
});
