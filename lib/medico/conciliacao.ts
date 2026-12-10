import { hojeEmBrasilia } from '@/lib/vitrine/datas';
import { competenciaCanonica } from './competencia';
import { cirurgiaRealizada } from './agenda';
import { proximaCobranca, reguaDo, vencimentoDa } from './regua';
import { normalizarDocumento } from './documento-leitura';
import type { Cirurgia, Demonstrativo, Hospital, ItemDemonstrativo } from './types';

// Regras da Área Médica (sub-projeto 100). PURO: roda no servidor (ao gravar)
// e no navegador (prévia e painel), para a conta ser a mesma nos dois lados.
//
// O centro é o cruzamento que o médico fazia à mão: demonstrativo do hospital
// x cirurgias feitas. O que foi feito e não apareceu em nenhum demonstrativo
// é pendência para cobrar.

export function diasEntre(de: string, ate: string): number {
  return Math.round((Date.parse(`${ate}T00:00:00Z`) - Date.parse(`${de}T00:00:00Z`)) / 86_400_000);
}

const PARTICULAS = new Set(['DA', 'DE', 'DO', 'DAS', 'DOS', 'E']);

/** Nome sem acento, em maiúsculas, sem partículas ("Maria da Silva" → ["MARIA","SILVA"]). */
export function partesDoNome(nome: string): string[] {
  return nome
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z\s.]/g, ' ')
    .split(/[\s.]+/)
    .filter(Boolean)
    // Em iniciais ("E. S. M.") toda letra conta: "E" só é partícula no meio de um nome por extenso.
    .filter((p, i, todas) => i === 0 || todas.every((x) => x.length === 1) || !PARTICULAS.has(p));
}

/**
 * Quanto dois nomes de paciente parecem a mesma pessoa:
 * 3 = iguais; 2 = primeiro e último nome batem, ou um é as iniciais do outro;
 * 1 = só o primeiro nome bate; 0 = pessoas diferentes.
 */
export function pontosDoPaciente(a: string, b: string): number {
  const pa = partesDoNome(a);
  const pb = partesDoNome(b);
  if (pa.length === 0 || pb.length === 0) return 0;
  if (pa.join(' ') === pb.join(' ')) return 3;

  const iniciais = (p: string[]) => p.map((x) => x[0]).join('');
  const soIniciais = (p: string[]) => p.every((x) => x.length === 1) || (p.length === 1 && p[0]!.length <= 4);
  if (soIniciais(pa) || soIniciais(pb)) {
    const ia = soIniciais(pa) ? pa.join('') : iniciais(pa);
    const ib = soIniciais(pb) ? pb.join('') : iniciais(pb);
    if (ia.length >= 2 && ia === ib) return 2;
    // Iniciais só de primeiro e último nome ("MS" para Maria Aparecida Silva).
    const pontas = (p: string[]) => (p.length >= 2 ? p[0]![0]! + p[p.length - 1]![0]! : '');
    const xa = soIniciais(pa) ? ia : pontas(pa);
    const xb = soIniciais(pb) ? ib : pontas(pb);
    return xa.length === 2 && xa === xb ? 2 : 0;
  }

  const primeiro = pa[0] === pb[0];
  const ultimo = pa[pa.length - 1] === pb[pb.length - 1];
  if (primeiro && ultimo && pa.length >= 2 && pb.length >= 2) return 2;
  // Um nome contido no outro ("Maria Silva" x "Maria Aparecida Silva Costa").
  const [curto, longo] = pa.length <= pb.length ? [pa, pb] : [pb, pa];
  if (curto.length >= 2 && curto.every((p) => longo.includes(p))) return 2;
  return primeiro ? 1 : 0;
}

/** Tolerância de data entre a lista do médico e o demonstrativo (cirurgia que vira a noite, digitação). */
export const TOLERANCIA_DIAS = 2;

type DadosParaCasar = Pick<ItemDemonstrativo, 'data' | 'paciente'> & Partial<Pick<ItemDemonstrativo, 'registro' | 'procedimento'>>;

function pontos(item: DadosParaCasar, c: Cirurgia): number {
  if (item.registro && c.registro && item.registro.trim().toLowerCase() !== c.registro.trim().toLowerCase()) return 0;
  if (item.procedimento && c.procedimento && normalizarDocumento(item.procedimento) !== normalizarDocumento(c.procedimento)) return 0;
  const p = pontosDoPaciente(item.paciente, c.paciente);
  if (p < 2) return 0;
  if (!item.data) return p === 3 ? 3 : 0; // sem data, só nome idêntico
  const d = Math.abs(diasEntre(item.data, c.data));
  if (d > TOLERANCIA_DIAS) return 0;
  return p * 2 + (d === 0 ? 2 : 1) + (item.registro && c.registro ? 10 : 0);
}

/**
 * Liga cada linha do demonstrativo à cirurgia que ela paga. Só considera
 * cirurgias do mesmo hospital que ainda não estão em outro demonstrativo, e
 * cada cirurgia é usada uma vez (a de maior pontuação fica com a linha).
 */
export function casarItens<T extends DadosParaCasar>(
  itens: T[],
  cirurgias: Cirurgia[],
  hospitalId: string,
  hoje = hojeEmBrasilia(),
): (T & { cirurgia_id: string | null })[] {
  const livres = cirurgias.filter((c) => c.hospital_id === hospitalId && !c.demonstrativo_id && cirurgiaRealizada(c, hoje));
  const pares: { i: number; c: Cirurgia; p: number }[] = [];
  itens.forEach((item, i) => {
    if (item.data && item.data > hoje) return;
    const candidatos = livres.map((c) => ({ i, c, p: pontos(item, c) })).filter((par) => par.p > 0).sort((a, b) => b.p - a.p);
    if (candidatos[0] && candidatos[0].p !== candidatos[1]?.p) pares.push(candidatos[0]);
  });
  pares.sort((a, b) => b.p - a.p);

  const destino = new Map<number, string>();
  const usadas = new Set<string>();
  for (const { i, c } of pares) {
    if (destino.has(i) || usadas.has(c.id)) continue;
    destino.set(i, c.id);
    usadas.add(c.id);
  }
  return itens.map((item, i) => ({ ...item, cirurgia_id: destino.get(i) ?? null }));
}

// ---------------------------------------------------------------------------
// Etapas do demonstrativo: recebido → nota pedida → nota emitida → nota
// enviada ao hospital → pago. Derivada das datas, nunca gravada.

export const ETAPAS = ['recebido', 'nota_pedida', 'nota_emitida', 'nota_enviada', 'pago'] as const;
export type Etapa = (typeof ETAPAS)[number];

export const ETAPA_LABEL: Record<Etapa, string> = {
  recebido: 'Demonstrativo recebido',
  nota_pedida: 'Nota pedida ao contador',
  nota_emitida: 'Nota emitida',
  nota_enviada: 'Nota enviada ao hospital',
  pago: 'Pago',
};

/** O que o médico precisa fazer para sair de cada etapa. */
export const PROXIMO_PASSO: Record<Etapa, string> = {
  recebido: 'Pedir a nota ao contador',
  nota_pedida: 'Registrar a nota que o contador emitiu',
  nota_emitida: 'Enviar a nota ao hospital',
  nota_enviada: 'Confirmar o pagamento',
  pago: '',
};

/** Na cobrança direta quem recebe a nota e paga é o paciente. */
export const ETAPA_LABEL_DIRETO: Record<Etapa, string> = {
  ...ETAPA_LABEL,
  recebido: 'Cobrança registrada',
  nota_enviada: 'Nota e Pix enviados ao paciente',
};
export const PROXIMO_PASSO_DIRETO: Record<Etapa, string> = { ...PROXIMO_PASSO, nota_emitida: 'Enviar a nota e o Pix ao paciente' };

/** Dias que o paciente tem para pagar a cobrança direta antes de virar aviso. */
export const PRAZO_DIRETO_DIAS = 3;

export function valorRecebido(d: Demonstrativo): number {
  return Math.round(((d.pago_em ? d.valor_pago ?? 0 : 0) + (d.recebido_alocado ?? 0)) * 100) / 100;
}

export function saldoDaNota(d: Demonstrativo): number {
  return Math.max(0, Math.round(((d.nota_liquido ?? d.valor_total) - valorRecebido(d)) * 100) / 100);
}

export function ultimaDataDePagamento(d: Demonstrativo): string | null {
  return [d.pago_em, d.ultimo_credito_em].filter((data): data is string => !!data).sort().at(-1) ?? null;
}

export function pagamentoIntegral(d: Demonstrativo): boolean {
  return valorRecebido(d) > 0 && saldoDaNota(d) === 0 && !!ultimaDataDePagamento(d);
}

export function recebimentosDaNota(d: Demonstrativo) {
  return [
    ...(d.pago_em && d.valor_pago !== null ? [{ data: d.pago_em, valor: d.valor_pago }] : []),
    ...(d.creditos_alocados ?? []),
  ];
}

export function situacaoFinanceira(d: Demonstrativo, hospitais: Hospital[], hoje: string) {
  const prazo = d.tipo === 'direto' ? PRAZO_DIRETO_DIAS : hospitais.find((h) => h.id === d.hospital_id)?.prazo_pagamento_dias ?? 30;
  const venceu = !!d.nota_enviada_em && (d.vencimento_em ? hoje > d.vencimento_em : diasEntre(d.nota_enviada_em, hoje) > prazo);
  if (pagamentoIntegral(d)) return 'Pago integralmente';
  if (d.pago_em && d.valor_pago === null) return 'Revisar pagamento anterior';
  if (valorRecebido(d) > 0) return venceu ? 'Parcialmente pago · saldo vencido' : 'Parcialmente pago';
  return venceu ? 'Vencido' : 'Aguardando pagamento';
}

export function etapaDe(d: Demonstrativo): Etapa {
  if (pagamentoIntegral(d)) return 'pago';
  if (d.nota_enviada_em) return 'nota_enviada';
  if (d.nota_emitida_em) return 'nota_emitida';
  if (d.nota_pedida_em) return 'nota_pedida';
  return 'recebido';
}

/** Dias que cada etapa pode ficar parada antes de virar aviso. */
export const PRAZO_ETAPA = { recebido: 2, nota_pedida: 3, nota_emitida: 1 } as const;
/** Lembrete interno: a nota vence em até N dias (o "D-3" da régua). */
export const DIAS_AVISO_VENCIMENTO = 3;

export type Aviso = {
  tipo: 'demonstrativo' | 'pendencia';
  gravidade: 'alta' | 'media';
  hospital_id: string;
  demonstrativo_id?: string;
  texto: string;
  dias: number;
};

function nomeDo(hospitais: Hospital[], id: string): string {
  return hospitais.find((h) => h.id === id)?.nome ?? 'Hospital';
}

/** Dias sem resposta depois dos quais vale reenviar a cobrança (último intervalo da régua padrão). */
export const DIAS_PARA_RECOBRAR = 30;

export type Pendencia = {
  cirurgia: Cirurgia;
  dias: number;
  atrasada: boolean;
  /** Quantas vezes já foi cobrada e há quantos dias foi a última (null = nunca cobrada). */
  vezes: number;
  diasSemResposta: number | null;
  /** Passou do prazo e nunca foi cobrada, ou a régua do hospital diz que é hora de cobrar de novo. */
  cobrarAgora: boolean;
  /** Quando venceu (prazo do demonstrativo do mês dela, ou o dia em que o demonstrativo chegou sem ela). */
  vencimento: string;
  /** Etapa da régua em que está (0 = nunca cobrada) e quando a próxima cobrança deve sair. */
  etapa: number;
  proxima: string;
  rotulo: string;
};

/** Cirurgias feitas que não apareceram em nenhum demonstrativo. */
// ---------------------------------------------------------------------------
// Ciclo mensal. O hospital não paga cirurgia por cirurgia: junta as do mês,
// a secretária fecha a relação no mês seguinte, o demonstrativo chega no fim
// desse mês (ou no começo do outro), aí sai a nota e o pagamento vem dias
// depois. Uma cirurgia de novembro só é pendência se o demonstrativo que
// deveria trazê-la chegou sem ela, ou se o prazo de ele chegar já passou.

/** Mês (AAAA-MM) deslocado em `passo` meses. */
export function mesMais(mes: string, passo: number): string {
  const [ano, m] = mes.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(ano, m - 1 + passo, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/**
 * Até quando o demonstrativo das cirurgias de um mês costuma chegar. Cada
 * hospital tem o seu ritmo (cadastro); o padrão é o dia 10 do segundo mês seguinte.
 */
export function limiteDoDemonstrativo(data: string, hospital?: Pick<Hospital, 'demonstrativo_meses' | 'demonstrativo_dia'> | null): string {
  const meses = hospital?.demonstrativo_meses ?? 2;
  const dia = hospital?.demonstrativo_dia ?? 10;
  return `${mesMais(data.slice(0, 7), meses)}-${String(dia).padStart(2, '0')}`;
}

/** A omissão exige cobertura integral confirmada para a mesma competência. */
export function cobreCompetenciaDaCirurgia(c: Cirurgia, d: Demonstrativo): boolean {
  const competencia = competenciaCanonica(c.competencia);
  return !!competencia && d.cobertura_integral === true && !d.conferencia_documental && d.tipo !== 'direto'
    && d.hospital_id === c.hospital_id && d.recebido_em >= c.data
    && competenciaCanonica(d.referencia) === competencia && !d.itens.some((i) => i.cirurgia_id === c.id);
}

export function ficouDeFora(c: Cirurgia, demonstrativos: Demonstrativo[]): boolean {
  return demonstrativos.some((d) => cobreCompetenciaDaCirurgia(c, d));
}

/** A cirurgia já deveria ter sido paga: ficou de fora de um demonstrativo, ou o prazo dele passou. */
export function passouDoCiclo(c: Cirurgia, demonstrativos: Demonstrativo[], hoje: string, hospitais: Hospital[] = []): boolean {
  return ficouDeFora(c, demonstrativos) || hoje > limiteDoDemonstrativo(competenciaCanonica(c.competencia) ?? c.data, hospitais.find((h) => h.id === c.hospital_id));
}

/**
 * Cirurgias feitas que não apareceram em nenhum demonstrativo. `atrasada`
 * marca as que já deveriam ter vindo (são as que valem cobrar); as outras
 * ainda estão dentro do ciclo do mês, esperando o demonstrativo.
 */
export function pendencias(cirurgias: Cirurgia[], hospitais: Hospital[], hoje: string, demonstrativos: Demonstrativo[] = []): Pendencia[] {
  return cirurgias
    .filter((c) => !c.demonstrativo_id && cirurgiaRealizada(c, hoje))
    .map((c) => {
      const dias = diasEntre(c.data, hoje);
      const cobrancas = c.cobrancas ?? [];
      const ultima = cobrancas.length > 0 ? [...cobrancas].sort().at(-1)! : null;
      const diasSemResposta = ultima ? diasEntre(ultima, hoje) : null;
      const hospital = hospitais.find((h) => h.id === c.hospital_id);
      const atrasada = passouDoCiclo(c, demonstrativos, hoje, hospitais);
      const vencimento = vencimentoDa(c, demonstrativos, hospital);
      const { etapa, proxima, rotulo } = proximaCobranca(vencimento, cobrancas, reguaDo(hospital));
      return {
        cirurgia: c,
        dias,
        atrasada,
        vezes: cobrancas.length,
        diasSemResposta,
        cobrarAgora: atrasada && hoje >= proxima,
        vencimento,
        etapa,
        proxima,
        rotulo,
      };
    })
    .sort((a, b) => Number(b.atrasada) - Number(a.atrasada) || b.dias - a.dias);
}

/** As cirurgias de um hospital que valem cobrar agora: feitas, fora de demonstrativo e já além do ciclo do mês. */
export function paraCobrar(cirurgias: Cirurgia[], demonstrativos: Demonstrativo[], hospitalId: string, hoje: string, hospitais: Hospital[] = []): Cirurgia[] {
  return pendencias(cirurgias.filter((c) => c.hospital_id === hospitalId),
    hospitais, hoje, demonstrativos).filter((p) => p.cobrarAgora).map((p) => p.cirurgia);
}

export type CicloDoMes = {
  mes: string;
  cirurgias: number;
  /** Já entraram num demonstrativo (pagas ou não). */
  noDemonstrativo: number;
  pagas: number;
  /** Deveriam ter vindo e não vieram. */
  deFora: number;
  /** Ainda dentro do prazo, esperando o demonstrativo do mês. */
  aguardando: number;
  /** Quando o demonstrativo desse mês costuma chegar. */
  previsao: string;
};

/** Um resumo por mês de competência, do mais recente para o mais antigo. */
export function ciclosMensais(cirurgias: Cirurgia[], demonstrativos: Demonstrativo[], hoje: string, hospitais: Hospital[] = [], quantos = 4): CicloDoMes[] {
  const pagos = new Set(demonstrativos.filter(pagamentoIntegral).map((d) => d.id));
  const porMes = new Map<string, Cirurgia[]>();
  for (const c of cirurgias) {
    if (!cirurgiaRealizada(c, hoje)) continue;
    const mes = c.data.slice(0, 7);
    porMes.set(mes, [...(porMes.get(mes) ?? []), c]);
  }
  return [...porMes.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .slice(0, quantos)
    .map(([mes, lista]) => {
      const abertas = lista.filter((c) => !c.demonstrativo_id);
      const deFora = abertas.filter((c) => passouDoCiclo(c, demonstrativos, hoje, hospitais)).length;
      // Com mais de um hospital no mês, vale a previsão mais distante entre as que ainda aguardam.
      const previsoes = abertas.map((c) => limiteDoDemonstrativo(c.data, hospitais.find((h) => h.id === c.hospital_id))).sort();
      return {
        mes,
        cirurgias: lista.length,
        noDemonstrativo: lista.length - abertas.length,
        pagas: lista.filter((c) => c.demonstrativo_id && pagos.has(c.demonstrativo_id)).length,
        deFora,
        aguardando: abertas.length - deFora,
        previsao: previsoes.at(-1) ?? limiteDoDemonstrativo(`${mes}-01`),
      };
    });
}

/** A fila do "o que fazer agora", do mais urgente para o menos. */
export function avisos(
  demonstrativos: Demonstrativo[],
  cirurgias: Cirurgia[],
  hospitais: Hospital[],
  hoje: string,
): Aviso[] {
  const out: Aviso[] = [];
  for (const d of demonstrativos) {
    const etapa = etapaDe(d);
    const direto = d.tipo === 'direto';
    const nome = direto ? `${d.pagador_nome || 'Paciente'} (cobrança direta)` : nomeDo(hospitais, d.hospital_id);
    const base = { tipo: 'demonstrativo' as const, hospital_id: d.hospital_id, demonstrativo_id: d.id };
    if (etapa === 'recebido') {
      const dias = diasEntre(d.recebido_em, hoje);
      out.push({ ...base, dias, gravidade: dias > PRAZO_ETAPA.recebido ? 'alta' : 'media', texto: `${nome}: pedir a nota` });
    } else if (etapa === 'nota_pedida') {
      const dias = diasEntre(d.nota_pedida_em!, hoje);
      if (dias > PRAZO_ETAPA.nota_pedida) out.push({ ...base, dias, gravidade: 'media', texto: `${nome}: contador não emitiu a nota` });
    } else if (etapa === 'nota_emitida') {
      const dias = diasEntre(d.nota_emitida_em!, hoje);
      out.push({ ...base, dias, gravidade: dias > PRAZO_ETAPA.nota_emitida ? 'alta' : 'media', texto: `${nome}: enviar a nota ${d.nota_numero || ''}`.replace(/\s+/g, ' ').trim() });
    } else if (etapa === 'nota_enviada') {
      const prazo = direto ? PRAZO_DIRETO_DIAS : (hospitais.find((h) => h.id === d.hospital_id)?.prazo_pagamento_dias ?? 30);
      const dias = d.vencimento_em ? prazo + diasEntre(d.vencimento_em, hoje) : diasEntre(d.nota_enviada_em!, hoje);
      if (dias > prazo) out.push({ ...base, dias, gravidade: 'alta', texto: `${nome}: pagamento atrasado` });
      else if (prazo - dias <= DIAS_AVISO_VENCIMENTO) {
        const faltam = prazo - dias;
        out.push({ ...base, dias, gravidade: 'media', texto: `${nome}: pagamento ${faltam === 0 ? 'vence hoje' : `vence em ${faltam} ${faltam === 1 ? 'dia' : 'dias'}`}` });
      }
    }
  }

  const porHospital = new Map<string, Pendencia[]>();
  for (const p of pendencias(cirurgias, hospitais, hoje, demonstrativos)) {
    if (!p.atrasada) continue;
    porHospital.set(p.cirurgia.hospital_id, [...(porHospital.get(p.cirurgia.hospital_id) ?? []), p]);
  }
  for (const [hospital_id, lista] of porHospital) {
    const n = lista.length;
    const aCobrar = lista.filter((p) => p.cobrarAgora).length;
    const semResposta = lista.filter((p) => p.vezes > 0).length;
    out.push({
      tipo: 'pendencia',
      gravidade: aCobrar === 0 ? 'media' : 'alta',
      hospital_id,
      dias: lista[0]!.dias,
      texto: `${nomeDo(hospitais, hospital_id)}: ${n} ${n === 1 ? 'cirurgia' : 'cirurgias'} sem pagamento, ${aCobrar === 0 ? 'aguardando o hospital' : semResposta > 0 ? 'cobrar de novo' : 'cobrar'}`,
    });
  }

  const peso = { alta: 0, media: 1 } as const;
  return out.sort((a, b) => peso[a.gravidade] - peso[b.gravidade] || b.dias - a.dias);
}

export type Resumo = {
  /** Demonstrativos recebidos e ainda não pagos. */
  aReceber: number;
  /** Pago no mês de `hoje`. */
  recebidoNoMes: number;
  /** Cirurgias sem demonstrativo: quantidade e valor (só das que têm valor informado). */
  pendentes: number;
  valorPendente: number;
  /** Hospital pagou menos do que o demonstrativo dizia. */
  pagoAMenos: number;
};

export function resumo(demonstrativos: Demonstrativo[], cirurgias: Cirurgia[], hoje: string, hospitais: Hospital[] = []): Resumo {
  const mes = hoje.slice(0, 7);
  let aReceber = 0;
  let recebidoNoMes = 0;
  let pagoAMenos = 0;
  for (const d of demonstrativos) {
    aReceber += saldoDaNota(d);
    recebidoNoMes += recebimentosDaNota(d).filter((r) => r.data.startsWith(mes)).reduce((s, r) => s + r.valor, 0);
    if (valorRecebido(d) > 0) pagoAMenos += saldoDaNota(d);
  }
  // Só conta o que já deveria ter sido pago: o que ainda está no ciclo do mês não é pendência.
  const abertas = cirurgias.filter((c) => !c.demonstrativo_id && cirurgiaRealizada(c, hoje) && passouDoCiclo(c, demonstrativos, hoje, hospitais));
  return {
    aReceber,
    recebidoNoMes,
    pendentes: abertas.length,
    valorPendente: abertas.reduce((s, c) => s + (c.valor ?? 0), 0),
    pagoAMenos,
  };
}

/** Soma das linhas, para quando o demonstrativo não traz o total. */
export function totalDosItens(itens: Pick<ItemDemonstrativo, 'valor'>[]): number {
  return Math.round(itens.reduce((s, i) => s + (i.valor ?? 0), 0) * 100) / 100;
}
