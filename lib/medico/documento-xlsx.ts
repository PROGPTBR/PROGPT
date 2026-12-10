import ExcelJS from 'exceljs';
import { inflateRawSync } from 'node:zlib';
import { readXlsxXml } from '@/lib/chat-attachments/xlsx-xml';
import { CAMPOS_TABELA_DOCUMENTO as CAMPOS, classificarDocumento, dadosHospitalNoDocumento, dataDocumento, normalizarDocumento, pacienteValido, procedimentoValido, valorDocumento, type LeituraDocumento, type LinhaDocumento, type TipoEntrada } from './documento-leitura';

type Celula = string | number | Date | null;
type Aba = { nome: string; linhas: Celula[][] };

const CAMPOS_COMPLEMENTARES = {
  hora: /^(hora|horario|hora da cirurgia)$/,
  funcao: /^(funcao|papel|funcao na cirurgia)$/,
  atendimento: /^(numero do atendimento|id do atendimento|atendimento)$/,
  carteirinha: /^(carteirinha|numero da carteirinha)$/,
  senha: /^(senha|senha de autorizacao)$/,
  tuss: /^(tuss|codigo tuss)$/,
  observacao: /^(observacao|observacoes)$/,
};
const CAMPOS_PLANILHA = { ...CAMPOS, ...CAMPOS_COMPLEMENTARES };
type Campo = keyof typeof CAMPOS_PLANILHA;

const str = (c: Celula | undefined): string => c instanceof Date ? c.toISOString().slice(0, 10) : String(c ?? '').trim();
const chave = (c: Celula | undefined) => normalizarDocumento(str(c));
const TOTALIZADOR = /^(sub ?total|soma|total(?: (?:geral|previsto|autorizado|pago|recebido|bruto|liquido|de procedimentos|a pagar|a receber))?)$/;
const RODAPE = /^(simulacao|observacoes?|legenda|fonte|emitido em|gerado em)( |$)/;
const MAX_LINHAS = 5000;
const MAX_COLUNAS = 128;

function cabecalho(row: Celula[]): Partial<Record<Campo, number>> {
  const mapa: Partial<Record<Campo, number>> = {};
  for (const campo of Object.keys(CAMPOS_PLANILHA) as Campo[]) {
    const col = row.findIndex((v) => CAMPOS_PLANILHA[campo].test(chave(v)));
    if (col >= 0) mapa[campo] = col;
  }
  return mapa;
}

function dataCelula(valor: Celula | undefined, date1904: boolean) {
  if (typeof valor === 'number' && valor >= 1 && valor <= 100_000) {
    const base = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, valor < 60 ? 31 : 30);
    if (!date1904 && Math.floor(valor) === 60) return null;
    return new Date(base + Math.floor(valor) * 86_400_000).toISOString().slice(0, 10);
  }
  return dataDocumento(str(valor));
}

export function lerAbas(abas: Aba[], date1904 = false): LeituraDocumento {
  const tipos = new Set<TipoEntrada>();
  const linhas: LinhaDocumento[] = [];
  const cabecalhos: string[] = [];
  let incompleta = false;
  let totalDivergente = false;
  for (const aba of abas) {
    const titulos: string[] = [aba.nome];
    let mapa: Partial<Record<Campo, number>> | undefined;
    let hospital = '';
    let competencia = '';
    let tipo: TipoEntrada = 'desconhecido';
    const inicio = linhas.length;
    const totais: { campo: 'previsto' | 'autorizado'; valor: number }[] = [];
    for (const row of aba.linhas) {
      const colunas = cabecalho(row);
      if (colunas.paciente !== undefined && (colunas.procedimento !== undefined || colunas.registro !== undefined)) {
        mapa = colunas;
        const tipoDoTitulo = classificarDocumento(titulos.join(' '));
        const colunasTipo = colunas.autorizado !== undefined ? 'autorizacao' : colunas.previsto !== undefined ? 'cirurgias' : 'desconhecido';
        tipo = tipoDoTitulo !== 'desconhecido' ? tipoDoTitulo : colunasTipo;
        if (tipo !== 'desconhecido') tipos.add(tipo);
        continue;
      }
      if (!mapa) {
        const etiqueta = chave(row[0]);
        if (etiqueta === 'cnpj do hospital' || etiqueta === 'razao social do hospital') {
          cabecalhos.push(row.length === 1 ? str(row[0]) : `${str(row[0]).replace(/:$/, '')}: ${str(row[1])}`);
        } else if (etiqueta.startsWith('cnpj do hospital ') || etiqueta.startsWith('razao social do hospital ')) {
          cabecalhos.push(str(row[0]));
        }
        if (CAMPOS.hospital.test(etiqueta)) hospital = str(row[1]);
        if (CAMPOS.competencia.test(etiqueta)) competencia = str(row[1]);
        titulos.push(row.map(str).join(' '));
        continue;
      }
      const get = (campo: Campo) => row[mapa![campo] ?? -1];
      const paciente = str(get('paciente'));
      const registro = str(get('registro'));
      const procedimento = str(get('procedimento'));
      const semPacienteOuData = !pacienteValido(paciente) && !str(get('data'));
      if (semPacienteOuData && row.some((v) => TOTALIZADOR.test(chave(v)))) {
        const rotulo = row.map(chave).find((v) => v === 'total previsto' || v === 'total autorizado');
        if (rotulo) {
          const campo = rotulo === 'total previsto' ? 'previsto' : 'autorizado';
          const valor = valorDocumento(str(get(campo) ?? get('generico')));
          if (valor !== null) totais.push({ campo, valor });
        }
        continue;
      }
      if (semPacienteOuData && !procedimento && RODAPE.test(chave(row.find((v) => str(v))))) continue;
      if (!paciente && !registro && !procedimento && !str(get('data'))) continue;
      if (/\b(cancelad[oa]|agendad[oa]|planejad[oa]|nao realizad[oa])\b/.test(chave(get('situacao')))) continue;
      const money = (campo: Campo) => {
        const value = get(campo);
        return valorDocumento(typeof value === 'number' ? value : str(value));
      };
      const data = dataCelula(get('data'), date1904);
      const complemento = tipo === 'cirurgias' ? Object.fromEntries(
        (Object.keys(CAMPOS_COMPLEMENTARES) as (keyof typeof CAMPOS_COMPLEMENTARES)[])
          .map((campo) => [campo, str(get(campo))]).filter(([, valor]) => valor),
      ) : {};
      const linha = {
        ...complemento,
        hospital: str(get('hospital')) || hospital,
        competencia: str(get('competencia')) || competencia,
        paciente, data, procedimento, registro, convenio: str(get('convenio')),
        previsto: money('previsto') ?? (tipo === 'cirurgias' ? money('generico') : null),
        autorizado: money('autorizado') ?? (tipo === 'autorizacao' || tipo === 'complementar' ? money('generico') : null),
        pago: money('pago'),
      };
      if (tipo === 'desconhecido' || !pacienteValido(paciente) || !data || !procedimentoValido(procedimento)) incompleta = true;
      linhas.push(linha);
    }
    if (!mapa) {
      const capa = classificarDocumento(titulos.join(' '));
      if (capa !== 'desconhecido') tipos.add(capa);
    }
    const linhasDaAba = linhas.slice(inicio);
    for (const { campo, valor } of totais) {
      if (linhasDaAba.some((l) => l[campo] === null) ||
          linhasDaAba.reduce((soma, l) => soma + Math.round(Number(l[campo]) * 100), 0) !== Math.round(valor * 100)) {
        totalDivergente = true;
      }
    }
  }
  const tipo = tipos.size === 1 ? [...tipos][0]! : 'desconhecido';
  const nomes = new Set(linhas.map((l) => normalizarDocumento(l.hospital)).filter(Boolean));
  const hospitalSugerido = nomes.size === 1 ? dadosHospitalNoDocumento(cabecalhos) : undefined;
  return {
    tipo,
    linhas,
    ...(incompleta && !totalDivergente && (tipo === 'autorizacao' || tipo === 'complementar') ? { parcialSeguro: true } : {}),
    ...(hospitalSugerido ? { hospitalSugerido } : {}),
    motivo: tipos.size > 1 ? 'O arquivo reúne tipos diferentes de documentos.'
      : linhas.length === 0 ? 'Nenhuma linha de procedimento foi localizada.'
      : incompleta ? 'Há linhas sem dados suficientes. Confira paciente, data e procedimento no original.'
      : totalDivergente ? 'O total declarado na planilha diverge da soma dos procedimentos. Confira o original.'
      : tipo === 'desconhecido' ? 'O documento não indica com segurança sua finalidade.' : null,
  };
}

function celula(value: ExcelJS.CellValue): Celula {
  if (value instanceof Date) return Number.isFinite(+value) ? value : null;
  if (typeof value === 'string' || typeof value === 'number') return value;
  if (!value || typeof value !== 'object') return null;
  if ('result' in value) return celula(value.result);
  if ('richText' in value) return value.richText.map((item) => item.text).join('');
  if ('text' in value) return value.text;
  return null;
}

export async function lerDocumentoXlsx(buf: Buffer): Promise<LeituraDocumento> {
  limitarExpansaoXlsx(buf);
  const workbook = new ExcelJS.Workbook();
  const peloXml = async () => {
    const { sheets, date1904 } = await readXlsxXml(buf, { columns: MAX_COLUNAS, rows: MAX_LINHAS, strict: true });
    return lerAbas(sheets.map((sheet) => ({ nome: sheet.name, linhas: sheet.rows })), date1904);
  };
  try {
    await workbook.xlsx.load(Uint8Array.from(buf).buffer, {
      ignoreNodes: ['drawing', 'legacyDrawing', 'picture'],
    });
  } catch {
    return peloXml();
  }
  const abas: Aba[] = [];
  let linhasLidas = 0;
  for (const sheet of workbook.worksheets) {
    if (sheet.state !== 'visible') continue;
    const linhas: Celula[][] = [];
    sheet.eachRow((row) => {
      if (++linhasLidas > MAX_LINHAS || row.cellCount > MAX_COLUNAS) throw new Error('A planilha excede o limite de leitura automática.');
      const cells = Array.from({ length: row.cellCount }, (_, i) => celula(row.getCell(i + 1).value));
      if (cells.some((c) => str(c))) linhas.push(cells);
    });
    if (linhas.length) abas.push({ nome: sheet.name, linhas });
  }
  return abas.length ? lerAbas(abas, workbook.properties.date1904) : peloXml();
}

/** O tamanho do download não limita o XLSX descomprimido. A checagem do ZIP
 * antecede o ExcelJS e limita a saída real, inclusive com metadados incorretos. */
function limitarExpansaoXlsx(buf: Buffer) {
  let fim = buf.length - 22;
  const minimo = Math.max(0, fim - 65_535);
  const invalido = () => new Error('Planilha inválida ou grande demais para leitura automática.');
  while (fim >= minimo && (buf.readUInt32LE(fim) !== 0x06054b50 || fim + 22 + buf.readUInt16LE(fim + 20) !== buf.length)) fim--;
  if (fim < minimo || buf.readUInt16LE(fim + 4) !== 0 || buf.readUInt16LE(fim + 6) !== 0) throw invalido();
  const quantidade = buf.readUInt16LE(fim + 10);
  const central = buf.readUInt32LE(fim + 16);
  if (quantidade === 0 || quantidade > 2048 || central + buf.readUInt32LE(fim + 12) !== fim) throw invalido();
  let pos = central;
  let restante = 48 * 1024 * 1024;
  for (let n = 0; n < quantidade; n++) {
    if (pos + 46 > fim || buf.readUInt32LE(pos) !== 0x02014b50) throw invalido();
    const flags = buf.readUInt16LE(pos + 8);
    const metodo = buf.readUInt16LE(pos + 10);
    const compactado = buf.readUInt32LE(pos + 20);
    const declarado = buf.readUInt32LE(pos + 24);
    const local = buf.readUInt32LE(pos + 42);
    if ((flags & 1) || declarado > restante || local + 30 > central || buf.readUInt32LE(local) !== 0x04034b50) throw invalido();
    const dados = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    if (dados + compactado > central) throw invalido();
    const real = metodo === 0 ? compactado
      : metodo === 8 ? inflateRawSync(buf.subarray(dados, dados + compactado), { maxOutputLength: Math.max(1, restante) }).length
      : -1;
    if (real !== declarado) throw invalido();
    restante -= real;
    pos += 46 + buf.readUInt16LE(pos + 28) + buf.readUInt16LE(pos + 30) + buf.readUInt16LE(pos + 32);
  }
  if (pos !== fim) throw invalido();
}

/** O diálogo de importação manual usa o conversor de anexos para Markdown. */
export function lerDocumentoTabular(texto: string): LeituraDocumento | null {
  const abas: Aba[] = [{ nome: '', linhas: [] }];
  let temTabela = false;
  for (const linha of texto.split(/\r?\n/)) {
    const t = linha.trim();
    if (t.startsWith('# ')) abas.push({ nome: t.slice(2), linhas: [] });
    else if (t.startsWith('|') && t.endsWith('|')) {
      const cells = t.slice(1, -1).split(/(?<!\\)\|/).map((v) => v.trim().replaceAll('\\|', '|'));
      if (!cells.every((c) => /^:?-+:?$/.test(c))) abas.at(-1)!.linhas.push(cells);
      temTabela = true;
    } else if (t) abas.at(-1)!.linhas.push([t]);
  }
  return temTabela ? lerAbas(abas) : null;
}
