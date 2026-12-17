import { isValidCnpj, normalizarCnpj } from '@/lib/validators/cnpj';

export const TIPOS_ENTRADA = {
  cirurgias: 'Planilha de cirurgias realizadas',
  autorizacao: 'Demonstrativo de honorários autorizados',
  complementar: 'Demonstrativo complementar',
  nota: 'Nota fiscal',
  comprovante: 'Comprovante de pagamento',
  desconhecido: 'Documento sem classificação segura',
} as const;

export type TipoEntrada = keyof typeof TIPOS_ENTRADA;

export const CAMPOS_TABELA_DOCUMENTO = {
  hospital: /^(hospital|nome (do )?hospital|unidade( hospitalar)?|estabelecimento|prestador hospitalar)$/,
  competencia: /^(competencia( de faturamento)?|referencia|mes (de referencia|competencia)|periodo)$/,
  paciente: /^(paciente|nome (do )?paciente|beneficiario|nome do beneficiario|segurado)$/,
  data: /^(data( (d[aeo] )?(cirurgia|procedimento|realizacao|atendimento|operacao))?|dt (cirurgia|procedimento|atendimento))$/,
  procedimento: /^(procedimento( realizado| cirurgico| tuss)?|cirurgia|descricao( (do )?procedimento)?|servico|ato cirurgico)$/,
  registro: /^(id( (do )?procedimento)?|identificador( do procedimento)?|registro|n (do )?(registro|guia)|numero (do |da )?(registro|guia)|guia|codigo da guia|atendimento|protocolo)$/,
  convenio: /^(convenio|operadora|plano( de saude)?)$/,
  previsto: /^valor (previsto|estimado|esperado|a receber)( r)?$/,
  autorizado: /^(valor (autorizado( para faturamento)?|liberado( para faturamento)?|a faturar)|honorarios autorizados)( r)?$/,
  pago: /^(valor (pago|recebido|creditado|efetivamente pago)|pagamento)( r)?$/,
  generico: /^(valor( unitario| bruto| liquido| a repassar)?|honorarios)( r)?$/,
  situacao: /^(situacao|status)$/,
};

export const normalizarDocumento = (texto: string) =>
  texto.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export function dataDocumento(valor: string): string | null {
  const br = /^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})$/.exec(valor);
  const anoPrimeiro = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(valor);
  const partes = br ? [br[3]!, br[2]!, br[1]!] : anoPrimeiro?.slice(1);
  if (!partes) return null;
  const iso = partes.map((p) => p.padStart(2, '0')).join('-');
  const dia = new Date(iso + 'T00:00:00Z');
  return Number.isFinite(+dia) && dia.toISOString().slice(0, 10) === iso ? iso : null;
}

export function valorDocumento(valor: string | number | null): number | null {
  if (typeof valor === 'string') {
    const text = valor.replace(/R\$|\s/gi, '');
    if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(text)) valor = Number(text.replaceAll('.', '').replace(',', '.'));
    else if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(text)) valor = Number(text.replaceAll(',', ''));
    else if (/^\d+([,.]\d{1,2})?$/.test(text)) valor = Number(text.replace(',', '.'));
    else return null;
  }
  return typeof valor === 'number' && Number.isFinite(valor) && valor >= 0 && valor <= 10_000_000 ? Math.round(valor * 100) / 100 : null;
}

export function pacienteValido(texto: string) {
  const valor = normalizarDocumento(texto);
  return /[a-z]/.test(valor) && !/^(null|nulo|none|undefined|n a|nao informad[oa]|nao identificad[oa]|sem (paciente|nome)|paciente( \d+| desconhecido)?|total( geral)?|subtotal)$/.test(valor);
}

export function procedimentoValido(texto: string) {
  const valor = normalizarDocumento(texto);
  return !!valor && !/^(null|nulo|none|undefined|n a|nao informad[oa]|nao identificad[oa]|sem procedimento|total( geral)?|subtotal)$/.test(valor);
}

export function classificarDocumento(texto: string): TipoEntrada {
  const t = normalizarDocumento(texto);
  const sinais: TipoEntrada[] = [];
  if (/\b(nfs e|nfse|nf e|nfe|danfe|nota fiscal (de servicos|eletronica|numero))\b/.test(t)) sinais.push('nota');
  if (/\b(comprovante (de )?(pagamento|pix|transferencia)|transferencia efetuada)\b/.test(t)) sinais.push('comprovante');
  if (/\b(demonstrativo complementar|repasse complementar|honorarios complementares)\b/.test(t)) sinais.push('complementar');
  else if (/\b(autorizados? para faturamento|liberados? para faturamento|valor autorizado|valor liberado|honorarios autorizados)\b/.test(t)) sinais.push('autorizacao');
  if (/\b(cirurgias realizadas|procedimentos realizados|mapa cirurgico|valor previsto|valor estimado)\b/.test(t)) sinais.push('cirurgias');
  if (sinais.length === 1) return sinais[0]!;
  return 'desconhecido';
}

export type LinhaDocumento = {
  hospital_id?: string | null;
  hospital: string;
  competencia: string;
  paciente: string;
  data: string | null;
  procedimento: string;
  registro: string;
  convenio: string;
  hora?: string;
  funcao?: string;
  atendimento?: string;
  carteirinha?: string;
  senha?: string;
  tuss?: string;
  observacao?: string;
  previsto: number | null;
  autorizado: number | null;
  pago: number | null;
};

export type LeituraDocumento = {
  tipo: TipoEntrada;
  linhas: LinhaDocumento[];
  motivo: string | null;
  parcialSeguro?: boolean;
  duplicado?: boolean;
  demonstrativo_aplicado?: string | null;
  processamento_linhas?: { linha: number; situacao: string }[];
  valorDocumento?: number;
  demonstrativoSugerido?: string;
  fiscal?: 'aguardando' | 'conferencia' | 'inconsistente' | 'validada';
  hospitalSugerido?: { cnpj?: string; razaoSocial?: string };
};

export function dadosHospitalNoDocumento(cabecalhos: string[]): LeituraDocumento['hospitalSugerido'] {
  const cnpjs = new Set<string>();
  const razoes = new Set<string>();
  for (const cabecalho of cabecalhos) {
    const match = /^([^:]+):\s*(.+)$/.exec(cabecalho);
    if (!match) continue;
    const campo = normalizarDocumento(match[1]!);
    const valor = match[2]!.trim();
    if (campo === 'cnpj do hospital') {
      const cnpj = normalizarCnpj(valor);
      if (cnpj) cnpjs.add(cnpj);
    }
    if (campo === 'razao social do hospital' && valor.length <= 200) razoes.add(valor);
  }
  const cnpj = cnpjs.size === 1 ? [...cnpjs][0]! : '';
  const razaoSocial = razoes.size === 1 ? [...razoes][0]! : undefined;
  return isValidCnpj(cnpj) || razaoSocial ? { cnpj: isValidCnpj(cnpj) ? cnpj : undefined, razaoSocial } : undefined;
}

/** Um valor de nota ou comprovante só sai de um rótulo explícito, sem somar números do documento. */
export function valorFiscalOuPago(texto: string, tipo: TipoEntrada) {
  const rotulo = tipo === 'nota' ? /\b(?:valor total (?:da nota|dos servicos)|valor da nfs e)\b/
    : tipo === 'comprovante' ? /\b(?:valor (?:pago|da transferencia|do pagamento|do pix)|total pago)\b/ : null;
  if (!rotulo) return null;
  const candidatos = new Set<number>();
  for (const linha of texto.split(/\r?\n/)) {
    if (!rotulo.test(normalizarDocumento(linha))) continue;
    const match = /(?:R\$\s*)?(\d+(?:\.\d{3})*,\d{2}|\d+\.\d{2})\s*$/i.exec(linha.trim());
    const valor = match ? valorDocumento(match[1]!) : null;
    if (valor !== null) candidatos.add(valor);
  }
  return candidatos.size === 1 ? [...candidatos][0]! : null;
}
