import { generateObject } from 'ai';
import { createOpenAI } from '@ai-sdk/openai';
import { z } from 'zod';

import { requireEnv } from '@/lib/env';
import { getOpenAIModel } from '@/lib/llm/openai';
import { recordApiUsage } from '@/lib/observability/api-usage';
import { dataDocumento, normalizarDocumento, pacienteValido, procedimentoValido, valorDocumento } from './documento-leitura';

// Leitura por IA da Área Médica (sub-projeto 100):
//  - a lista de cirurgias como o médico a tem (mensagens do grupo de WhatsApp,
//    anotações, planilha colada);
//  - o demonstrativo que o hospital manda por e-mail (texto, PDF, Excel).
//
// Esquemas 100% obrigatórios (nulos em vez de opcionais): o tier de geração
// em produção liga o modo estrito do structured output (ver
// tests/lib/llm/structured-output-strict.test.ts).

const Linha = z.object({
  data: z.string().nullable(),
  paciente: z.string().nullable(),
  procedimento: z.string().nullable(),
  convenio: z.string().nullable(),
  valor: z.number().nullable(),
});

export const CirurgiasExtraidasSchema = z.object({
  cirurgias: z.array(
    Linha.extend({
      hospital: z.string().nullable(),
      funcao: z.string().nullable(),
      registro: z.string().nullable(),
      atendimento: z.string().nullable(),
      carteirinha: z.string().nullable(),
      senha: z.string().nullable(),
      tuss: z.string().nullable(),
    }),
  ),
});

export const DemonstrativoExtraidoSchema = z.object({
  hospital: z.string().nullable(),
  referencia: z.string().nullable(),
  valor_total: z.number().nullable(),
  itens: z.array(Linha),
});

export type CirurgiasExtraidas = z.infer<typeof CirurgiasExtraidasSchema>;
export type DemonstrativoExtraido = z.infer<typeof DemonstrativoExtraidoSchema> & { leitura_parcial?: boolean };

const REGRAS = `- data no formato AAAA-MM-DD. Quando o texto traz só dia e mês, use o ano mais recente que não deixe a data no futuro em relação a hoje.
- paciente: o nome ou as iniciais exatamente como aparecem.
- procedimento: o nome da cirurgia ou do procedimento.
- convenio: o plano de saúde, ou "Particular" se o texto disser.
- valor: o valor em reais como número (1234.56). Se não aparecer, null.
Copie como está: não invente paciente, data nem valor. O que não aparecer volta null. Não use travessão.`;

function systemCirurgias(hoje: string, hospitais: string[]) {
  return `Você organiza a lista de cirurgias feitas por um médico brasileiro. O texto vem de mensagens de WhatsApp, anotações ou planilha colada. Hoje é ${hoje}.

O texto também pode ser a planilha de pendências do próprio médico (colunas Data, Médico, Função, Nº Registro, Paciente, Convênio, Procedimento) ou a planilha de sobreaviso que ele manda ao hospital (colunas Atendimento, Carteirinha, Paciente, Data cirurgia, Senha autorização, Médico executante, Procedimento TUSS): nesse caso cada linha é uma cirurgia.

Devolva uma linha por cirurgia REALIZADA. Ignore conversa, confirmações, agendamentos cancelados e mensagens que não são cirurgia.

${REGRAS}
- funcao: o papel do médico na cirurgia quando o texto disser, exatamente um de: Cirurgião, 1º Auxiliar, 2º Auxiliar, 3º Auxiliar, Anestesista, Instrumentador. Senão null.
- registro: o número de registro da descrição cirúrgica, se aparecer.
- atendimento: o número do atendimento no hospital, se aparecer. carteirinha: o número da carteirinha do convênio. senha: a senha de autorização. tuss: o(s) código(s) TUSS do procedimento, separados por ponto e vírgula quando forem vários. Tudo como texto; o que não aparecer volta null.
- procedimento: mantenha os códigos (ex.: 30733073) junto do nome quando vierem.
- convenio: quando vier operadora e plano ("Bradesco / Nacional III"), mantenha os dois.
- hospital: o hospital onde a cirurgia foi feita, se o texto disser. Hospitais cadastrados: ${hospitais.join('; ') || 'nenhum'}. Se for um deles, use o nome exatamente como cadastrado.`;
}

function systemDemonstrativo(hoje: string) {
  return `Você lê o demonstrativo de pagamento que um hospital brasileiro envia ao médico: a relação das cirurgias e procedimentos que o hospital vai pagar. Hoje é ${hoje}.

- hospital: o hospital que emitiu o demonstrativo.
- referencia: o período ou a competência (ex.: "outubro/2026", "repasse 15/11").
- valor_total: o total a pagar ao médico (valor líquido de repasse, se houver líquido e bruto).
- itens: somente linhas explícitas de honorários autorizados. Nunca derive linhas de quantidades ou totais. Ignore listas de cirurgias realizadas, notas e comprovantes.

${REGRAS}`;
}

function modelo() {
  const openai = createOpenAI({ apiKey: requireEnv('OPENAI_API_KEY') });
  const model = getOpenAIModel('generation');
  return { model, provider: openai(model) };
}

function cached(meta: unknown): number {
  const v = (meta as { openai?: { cachedPromptTokens?: unknown } } | undefined)?.openai?.cachedPromptTokens;
  return typeof v === 'number' ? v : 0;
}

const MAX_TEXTO = 60_000;

/** Só aceita data válida no formato certo; o resto vira null para o médico preencher. */
export function dataLimpa(v: string | null): string | null {
  return v ? dataDocumento(v) : null;
}

const DATA_EVIDENCIA = /\b(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{4})\b/g;
const MOEDA_EVIDENCIA = /R\$\s*\d+(?:[.,]\d+)*|\b\d+(?:[.,]\d{3})*[.,]\d{2}\b/g;
const PACIENTE_CAMPO = /^(?:paciente|benefici[aá]rio|nome do paciente)\s*:\s*(.+)$/i;

/** Valida uma linha tabular ou um bloco delimitado pelo campo Paciente. */
export function linhaDemonstrativoComEvidencia(item: z.infer<typeof Linha>, fonte: string): boolean {
  const data = dataLimpa(item.data);
  if (!data || !item.paciente || !pacienteValido(item.paciente) || !item.procedimento || !procedimentoValido(item.procedimento) || item.valor === null) return false;
  const paciente = normalizarDocumento(item.paciente);
  const procedimento = normalizarDocumento(item.procedimento);
  const linhas = fonte.split(/\r?\n/).map((linha) => linha.trim());
  const datasIguais = (linha: string) => [...linha.matchAll(DATA_EVIDENCIA)].some(([valor]) => dataDocumento(valor) === data);
  const camposRegex = {
    data: /^(?:data(?:\s+d[aeo]\s+(?:cirurgia|procedimento|atendimento|realiza[cç][aã]o))?)\s*:\s*(.+)$/i,
    procedimento: /^(?:procedimento|cirurgia|descri[cç][aã]o do procedimento)\s*:\s*(.+)$/i,
    autorizado: /^(?:valor\s+)?(?:autorizado|liberado)(?:\s+para faturamento)?\s*:\s*(.+)$/i,
  };
  for (let i = 0; i < linhas.length; i++) {
    const linha = linhas[i]!;
    const identificado = PACIENTE_CAMPO.exec(linha);
    if (identificado && normalizarDocumento(identificado[1]!) === paciente) {
      const campos = { data: [] as string[], procedimento: [] as string[], autorizado: [] as string[] };
      for (const parte of linhas.slice(i + 1, i + 10)) {
        if (!parte || PACIENTE_CAMPO.test(parte) || /^(?:sub)?total\b/i.test(parte)) break;
        for (const k of ['data','procedimento','autorizado'] as const) {
          const valor = camposRegex[k].exec(parte)?.[1];
          if (valor) campos[k].push(valor);
        }
      }
      if (campos.data.length === 1 && datasIguais(campos.data[0]!)
        && campos.procedimento.length === 1 && normalizarDocumento(campos.procedimento[0]!) === procedimento
        && campos.autorizado.length === 1 && valorDocumento(campos.autorizado[0]!) === item.valor) return true;
    }
    const palavras = (' ' + normalizarDocumento(linha) + ' ');
    if (!palavras.includes(' ' + paciente + ' ') || !palavras.includes(' ' + procedimento + ' ') || !datasIguais(linha)
      || /\b(total|glosa(?:do|da)?|pago|recebido|previsto|apresentado)\b/i.test(linha)) continue;
    const valores = [...linha.replace(DATA_EVIDENCIA,'').matchAll(MOEDA_EVIDENCIA)];
    if (valores.length === 1 && valorDocumento(valores[0]![0].trim()) === item.valor) return true;
  }
  return false;
}

export async function extrairCirurgias(
  texto: string,
  hoje: string,
  hospitais: string[],
  userId: string,
): Promise<CirurgiasExtraidas> {
  const { model, provider } = modelo();
  const out = await generateObject({
    model: provider,
    system: systemCirurgias(hoje, hospitais),
    schema: CirurgiasExtraidasSchema,
    messages: [{ role: 'user', content: texto.slice(0, MAX_TEXTO) }],
  });
  void recordApiUsage({
    provider: 'openai',
    operation: 'medico-ler-cirurgias',
    model,
    tokensIn: out.usage.promptTokens,
    tokensOut: out.usage.completionTokens,
    tokensCached: cached(out.providerMetadata),
    callCount: 1,
    userId,
  });
  return {
    cirurgias: out.object.cirurgias
      .filter((c) => c.paciente && pacienteValido(c.paciente) && normalizarDocumento(texto).includes(normalizarDocumento(c.paciente)))
      .map((c) => ({ ...c, data: dataLimpa(c.data) })),
  };
}

export async function extrairDemonstrativo(texto: string, hoje: string, userId: string): Promise<DemonstrativoExtraido> {
  const { model, provider } = modelo();
  const out = await generateObject({
    model: provider,
    system: systemDemonstrativo(hoje),
    schema: DemonstrativoExtraidoSchema,
    messages: [{ role: 'user', content: texto.slice(0, MAX_TEXTO) }],
  });
  void recordApiUsage({
    provider: 'openai',
    operation: 'medico-ler-demonstrativo',
    model,
    tokensIn: out.usage.promptTokens,
    tokensOut: out.usage.completionTokens,
    tokensCached: cached(out.providerMetadata),
    callCount: 1,
    userId,
  });
  const itens = out.object.itens.filter((i) => linhaDemonstrativoComEvidencia(i, texto.slice(0, MAX_TEXTO)))
    .map((i) => ({ ...i, data: dataLimpa(i.data) }));
  const leitura_parcial = itens.length !== out.object.itens.length;
  return {
    ...out.object,
    itens,
    ...(leitura_parcial ? { leitura_parcial } : {}),
    valor_total: itens.length ? itens.reduce((centavos, i) => centavos + Math.round((i.valor ?? 0) * 100), 0) / 100 : null,
  };
}
