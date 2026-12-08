import {
  CAMPOS_TABELA_DOCUMENTO, classificarDocumento, dataDocumento, dadosHospitalNoDocumento, normalizarDocumento,
  pacienteValido, procedimentoValido, valorDocumento, valorFiscalOuPago,
  type LeituraDocumento, type LinhaDocumento, type TipoEntrada,
} from './documento-leitura';

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_PAGINAS = 30;
const MAX_CARACTERES = 160_000;
const MAX_LINHAS = 300;
const LIMITE = 'O PDF excede o limite de leitura automática. Confira o original ou divida o demonstrativo.';
const TABELA = 'Não foi possível identificar todas as linhas da tabela com segurança. Confira o original.';
const MESES = 'janeiro fevereiro marco abril maio junho julho agosto setembro outubro novembro dezembro'.split(' ');
const COMPETENCIA = /^(?:compet[eê]ncia(?:\s+(?:de|do)\s+(?:liberaç[aã]o|faturamento|demonstrativo))?|refer[eê]ncia|per[ií]odo)\s*[:–-]\s*(.+)$/i;
const HOSPITAL = /^(?:hospital|unidade(?: hospitalar)?|prestador hospitalar|estabelecimento)\s*:\s*(.+)$/i;
const SUBTOTAL = /^(?:sub ?total|total (?:da |desta )?pagina)$/;
const TOTAL = /^total(?: (?:geral|do demonstrativo|autorizado|liberado|previsto|a faturar|de honorarios))?$/;
const PAGINA = /^(?:pagina )?\d+ (?:de )?\d+$|^pagina \d+$/;
const RODAPE = /^(?:observa[cç][aã]o|observa[cç][oõ]es|legenda|documento fict[ií]cio|gerado em)\b/i;
const MOEDA = /^(?:R\$\s*)?(?:\d+|\d{1,3}(?:[. ]\d{3})+),\d{2}$|^(?:R\$\s*)?\d+\.\d{2}$|^R\$\s*\d+$/i;
type Campo = keyof typeof CAMPOS_TABELA_DOCUMENTO;
type Trecho = { x: number; y: number; largura: number; texto: string };
type Coluna = { campo: Campo | undefined; inicio: number };
type ItemPdf = { str: string; transform: number[]; width: number };
type DocumentoPdf = {
  numPages: number;
  getPage(n: number): Promise<{ getTextContent(): Promise<{ items: ItemPdf[] }> }>;
};
type CargaPdf = PromiseLike<DocumentoPdf> & { destroy(): Promise<void> };

function revisar(motivo: string, tipo: TipoEntrada = 'desconhecido', valorDocumento?: number): LeituraDocumento {
  return { tipo, linhas: [], motivo, ...(valorDocumento === undefined ? {} : { valorDocumento }) };
}

function linhasPosicionais(itens: ItemPdf[]): Trecho[][] {
  const ordenados = itens.flatMap(({ str, transform, width }) => {
    const texto = str.replace(/\s+/g, ' ').trim();
    if (!texto) return [];
    const [a, b, c, d, x, y] = transform;
    if (x === undefined || y === undefined || ![a, b, c, d, x, y, width].every(Number.isFinite)
      || a! <= 0 || d! <= 0 || Math.abs(b!) > 0.5 || Math.abs(c!) > 0.5 || width < 0) throw new Error(TABELA);
    return [{ x, y, largura: width, texto }];
  }).sort((a, b) => b.y - a.y || a.x - b.x);
  const linhas: Trecho[][] = [];
  for (const trecho of ordenados) {
    const anterior = linhas.at(-1);
    // Diferenças de fonte na mesma linha deslocam ligeiramente a linha de base.
    if (anterior && anterior[0]!.y - trecho.y <= 2.5) anterior.push(trecho);
    else linhas.push([trecho]);
  }
  return linhas.map((linha) => linha.sort((a, b) => a.x - b.x));
}

function campoDoCabecalho(texto: string): Campo | undefined {
  const chave = normalizarDocumento(texto);
  return (Object.keys(CAMPOS_TABELA_DOCUMENTO) as Campo[]).find((campo) => CAMPOS_TABELA_DOCUMENTO[campo].test(chave));
}

function cabecalho(linha: Trecho[]): Coluna[] | null {
  const campos = linha.map((trecho) => campoDoCabecalho(trecho.texto));
  if (!(['data', 'paciente', 'procedimento'] as const).every((campo) => campos.includes(campo))) return null;
  const mapeados = campos.filter(Boolean);
  if (new Set(mapeados).size !== mapeados.length) throw new Error(TABELA);
  return linha.map((trecho, i) => {
    const anterior = linha[i - 1];
    const folga = anterior ? Math.max(0, Math.min(15, (trecho.x - anterior.x - anterior.largura) / 2)) : 15;
    return { campo: campos[i], inicio: trecho.x - folga };
  });
}

function lerColunas(linha: Trecho[], colunas: Coluna[]) {
  const campos: Partial<Record<Campo, string>> = {};
  for (const trecho of linha) {
    const indice = colunas.findLastIndex((coluna) => trecho.x >= coluna.inicio);
    if (indice < 0) throw new Error(TABELA);
    const proxima = colunas[indice + 1];
    if (proxima && trecho.x + trecho.largura > proxima.inicio + 3) throw new Error(TABELA);
    const campo = colunas[indice]!.campo;
    if (campo) campos[campo] = [campos[campo], trecho.texto].filter(Boolean).join(' ');
  }
  return campos;
}

function competencia(valor: string) {
  const partes = normalizarDocumento(valor).replace(/ de /g, ' ').split(' ');
  const [a, b] = partes;
  if (partes.length !== 2 || !a || !b) return null;
  const [mes, ano] = a.length === 4 && /^\d+$/.test(a) ? [b, a] : [a, b];
  const numero = /^\d{1,2}$/.test(mes) ? Number(mes) : MESES.indexOf(mes) + 1;
  return numero >= 1 && numero <= 12 && /^(?:19|20)\d{2}$/.test(ano) ? `${String(numero).padStart(2, '0')}/${ano}` : null;
}

function totalDaLinha(linha: Trecho[]) {
  const texto = linha.map((t) => t.texto).join(' ');
  const partes = /^(.*?)(?:\s*[:–-]\s*|\s+)((?:R\$\s*)?[\d., ]+)$/i.exec(texto);
  const rotulo = normalizarDocumento(partes?.[1] ?? texto);
  if (!TOTAL.test(rotulo) && !SUBTOTAL.test(rotulo)) return null;
  const valor = partes && valorDocumento(partes[2]!.trim());
  if (valor === null) throw new Error('Há um total ou subtotal sem valor válido. Confira o original.');
  return { geral: TOTAL.test(rotulo), centavos: Math.round(valor * 100) };
}

function tipoDaTabela(titulos: string[], colunas: Coluna[]): TipoEntrada {
  const tipo = classificarDocumento(titulos.join(' '));
  const previsto = colunas.some((c) => c.campo === 'previsto');
  const autorizado = colunas.some((c) => c.campo === 'autorizado');
  if (colunas.some((c) => c.campo === 'pago')) return 'desconhecido';
  if (tipo === 'cirurgias') return autorizado ? 'desconhecido' : tipo;
  if (tipo === 'autorizacao' || tipo === 'complementar') return tipo;
  if (tipo !== 'desconhecido' || previsto === autorizado) return 'desconhecido';
  if (titulos.some((t) => classificarDocumento(t) !== 'desconhecido')) return 'desconhecido';
  return autorizado ? 'autorizacao' : 'cirurgias';
}

function interpretarPaginas(paginas: Trecho[][][]): LeituraDocumento {
  const hospitais = new Map<string, string>();
  const competencias = new Set<string>();
  const titulos: string[] = [];
  const linhas: LinhaDocumento[] = [];
  let tipo: TipoEntrada = 'desconhecido';
  let total: number | undefined;
  let soma = 0;
  let subtotal = 0;
  try {
    if (!paginas.some((pagina) => pagina.some((linha) => cabecalho(linha)))) {
      const texto = paginas.flat().map((linha) => linha.map((t) => t.texto).join(' ')).join('\n');
      const fiscal = classificarDocumento(texto);
      if (fiscal === 'nota' || fiscal === 'comprovante') {
        return revisar('Confira o original para vincular a nota fiscal ou o comprovante.', fiscal, valorFiscalOuPago(texto, fiscal) ?? undefined);
      }
      return revisar(TABELA, fiscal);
    }
    for (const pagina of paginas) {
      let colunas: Coluna[] | null = null;
      let rodape = false;
      let linhasNaPagina = 0;
      for (const linha of pagina) {
        const texto = linha.map((t) => t.texto).join(' ');
        if (PAGINA.test(normalizarDocumento(texto))) continue;
        const novoCabecalho = cabecalho(linha);
        if (novoCabecalho) {
          const detectado = tipoDaTabela(titulos, novoCabecalho);
          if (detectado === 'desconhecido' || total !== undefined || (tipo !== 'desconhecido' && detectado !== tipo)) throw new Error(TABELA);
          tipo = detectado;
          colunas = novoCabecalho;
          rodape = false;
          continue;
        }
        if (!colunas) {
          if (linha.some((t) => dataDocumento(t.texto)) && linha.some((t) => MOEDA.test(t.texto))) throw new Error(TABELA);
          const hospital = HOSPITAL.exec(texto)?.[1]
            ?? (/^hospital\s+\p{L}/iu.test(texto) ? texto.split('|')[0]!.trim() : undefined);
          if (hospital) hospitais.set(normalizarDocumento(hospital), hospital);
          const referencia = COMPETENCIA.exec(texto);
          if (referencia) {
            const valor = competencia(referencia[1]!);
            if (!valor) throw new Error('Há uma competência inválida no PDF. Confira o original.');
            competencias.add(valor);
          }
          titulos.push(texto);
          continue;
        }
        const resumo = totalDaLinha(linha);
        if (resumo) {
          if (total !== undefined || (resumo.geral ? soma : subtotal) !== resumo.centavos) {
            throw new Error('O total declarado no PDF diverge da soma dos procedimentos. Confira o original.');
          }
          if (resumo.geral) total = resumo.centavos;
          subtotal = 0;
          continue;
        }
        if (RODAPE.test(texto)) rodape = true;
        if (rodape || total !== undefined) {
          if (linha.length > 1 || linha.some((t) => dataDocumento(t.texto) || MOEDA.test(t.texto))) throw new Error(TABELA);
          continue;
        }
        const campos = lerColunas(linha, colunas);
        const data = dataDocumento(campos.data ?? '');
        const paciente = campos.paciente ?? '';
        const procedimento = campos.procedimento ?? '';
        const campoValor = tipo === 'cirurgias' ? 'previsto' : 'autorizado';
        const valor = valorDocumento(campos[campoValor] ?? campos.generico ?? null);
        const previsto = tipo === 'cirurgias' ? valor : valorDocumento(campos.previsto ?? null);
        if (!data || !pacienteValido(paciente) || !procedimentoValido(procedimento) || valor === null
          || (campos.previsto && previsto === null) || campos.pago || campos.situacao) throw new Error(TABELA);
        const referencia = campos.competencia ? competencia(campos.competencia) : '';
        if (referencia === null) throw new Error('Há uma competência inválida no PDF. Confira o original.');
        linhas.push({
          hospital: campos.hospital ?? '', competencia: referencia, paciente, data, procedimento, registro: campos.registro ?? '',
          convenio: campos.convenio ?? '', previsto, autorizado: tipo === 'cirurgias' ? null : valor, pago: null,
        });
        linhasNaPagina++;
        subtotal += Math.round(valor * 100);
        soma += Math.round(valor * 100);
        if (linhas.length > MAX_LINHAS) throw new Error(LIMITE);
      }
      if (!colunas || !linhasNaPagina) throw new Error(TABELA);
    }
    const hospitalPadrao = hospitais.size === 1 ? [...hospitais.values()][0]! : '';
    const competenciaPadrao = competencias.size === 1 ? [...competencias][0]! : '';
    const completas = linhas.map((l) => ({
      ...l, hospital: l.hospital || hospitalPadrao, competencia: l.competencia || competenciaPadrao,
    }));
    for (const linha of completas) {
      hospitais.set(normalizarDocumento(linha.hospital), linha.hospital);
      if (linha.competencia) competencias.add(linha.competencia);
    }
    if (hospitais.size !== 1 || hospitais.has('') || competencias.size > 1
      || (tipo !== 'cirurgias' && completas.some((l) => !l.competencia))) {
      throw new Error('O PDF precisa indicar um único hospital e, para autorizações, uma única competência.');
    }
    const hospitalSugerido = dadosHospitalNoDocumento(titulos);
    return { tipo, linhas: completas, motivo: null, ...(hospitalSugerido ? { hospitalSugerido } : {}),
      ...(total === undefined ? {} : { valorDocumento: total / 100 }) };
  } catch (erro) {
    return revisar(erro instanceof Error ? erro.message : TABELA, tipo);
  }
}

export async function lerDocumentoPdf(bytes: Buffer): Promise<LeituraDocumento> {
  if (bytes.length > MAX_BYTES) return revisar(LIMITE);
  let carga: CargaPdf | undefined;
  try {
    // Usamos a leitura posicional do PDF.js já instalado, sem renderizar nem executar ações do PDF.
    // @ts-expect-error O PDF.js incluído no pdf-parse não publica tipos.
    const { default: leitor } = await import('pdf-parse/lib/pdf.js/v1.10.100/build/pdf.js');
    leitor.isEvalSupported = false;
    carga = leitor.getDocument({ data: Uint8Array.from(bytes), stopAtErrors: true }) as CargaPdf;
    const documento = await carga;
    if (documento.numPages > MAX_PAGINAS) return revisar(LIMITE);
    const paginas: Trecho[][][] = [];
    let caracteres = 0;
    for (let numero = 1; numero <= documento.numPages; numero++) {
      const pagina = await documento.getPage(numero);
      const { items } = await pagina.getTextContent();
      for (const item of items) caracteres += item.str.length;
      if (caracteres > MAX_CARACTERES) return revisar(LIMITE);
      const linhas = linhasPosicionais(items);
      if (!linhas.length) return revisar('Há páginas sem texto legível no PDF. Confira o original.');
      paginas.push(linhas);
    }
    return interpretarPaginas(paginas);
  } catch {
    return revisar('Não foi possível extrair todo o texto do PDF. Confira o original.');
  } finally {
    await carga?.destroy().catch(() => undefined);
  }
}
