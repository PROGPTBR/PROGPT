import { posix } from 'node:path';
import JSZip from 'jszip';
import { SaxesParser, type SaxesTagNS } from 'saxes';

type Cell = string | number | null;
type Limits = { columns: number; rows: number; strict?: boolean };
const sheetNamespaces = new Set(['http://schemas.openxmlformats.org/spreadsheetml/2006/main', 'http://purl.oclc.org/ooxml/spreadsheetml/main']);
const relationshipNamespaces = new Set(['http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'http://purl.oclc.org/ooxml/officeDocument/relationships']);
const attr = (tag: SaxesTagNS, key: string) => tag.attributes[key]?.value;
const is = (tag: SaxesTagNS | undefined, name: string) => tag?.local === name && sheetNamespaces.has(tag.uri);

function scan(xml: string, open: (tag: SaxesTagNS, parent?: SaxesTagNS) => void, close?: (tag: SaxesTagNS) => void, onText?: (value: string) => void) {
  const parser = new SaxesParser({ xmlns: true });
  const stack: SaxesTagNS[] = [];
  parser.on('doctype', () => { throw new Error('OOXML com DTD não é suportado.'); });
  parser.on('opentag', (tag) => { open(tag, stack.at(-1)); stack.push(tag); });
  parser.on('closetag', (tag) => { close?.(tag); stack.pop(); });
  if (onText) {
    parser.on('text', onText);
    parser.on('cdata', onText);
  }
  parser.write(xml).close();
}

function relationships(xml: string, source: string) {
  const result = new Map<string, { type: string; path: string }>();
  scan(xml, (tag) => {
    if (tag.uri !== 'http://schemas.openxmlformats.org/package/2006/relationships' || tag.local !== 'Relationship' || attr(tag, 'TargetMode') === 'External') return;
    const id = attr(tag, 'Id');
    const type = attr(tag, 'Type')?.split('/').at(-1);
    const target = attr(tag, 'Target');
    if (!id || !type || !target || /^[a-z][a-z0-9+.-]*:|^\/\/|[\\?#]/i.test(target)) return;
    // Os caminhos internos são relativos à parte de origem ou à raiz do ZIP.
    result.set(id, { type, path: posix.resolve('/', posix.dirname(source), decodeURI(target)).slice(1) });
  });
  return result;
}

function dateStyles(xml: string) {
  const formats = new Set([14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 34, 35, 36, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
  const styles: number[] = [];
  scan(xml, (tag, parent) => {
    const id = Number(attr(tag, 'numFmtId'));
    if (is(tag, 'numFmt') && is(parent, 'numFmts')) {
      const fmt = (attr(tag, 'formatCode') ?? '').replace(/"[^"]*"|\[[^\]]*\]|[\\_*]./g, '');
      if (/[yd]/i.test(fmt)) formats.add(id);
    }
    if (is(tag, 'xf') && is(parent, 'cellXfs')) styles.push(id);
  });
  return styles.map((id) => formats.has(id));
}

function sharedStrings(xml: string) {
  const strings: string[] = [];
  let item = '';
  let capture = false;
  scan(xml, (tag, parent) => {
    if (is(tag, 'si')) item = '';
    if (is(tag, 't') && (is(parent, 'si') || is(parent, 'r'))) capture = true;
  }, (tag) => {
    if (is(tag, 't')) capture = false;
    if (is(tag, 'si')) strings.push(item);
  }, (value) => { if (capture) item += value; });
  return strings;
}

type RawCell = { column: number; type?: string; style: number; value: string };
function decode({ type, style, value }: RawCell, strings: string[], dates: boolean[], date1904: boolean): Cell {
  if (type === 's') return /^\d+$/.test(value) ? strings[Number(value)] ?? null : null;
  if (type === 'str' || type === 'inlineStr') return value;
  if (type === 'b') return value === '1' ? 'true' : value === '0' ? 'false' : null;
  if (type === 'd') return /^\d{4}-\d{2}-\d{2}(?:T|$)/.test(value) ? value.slice(0, 10) : null;
  if ((type && type !== 'n') || !value.trim() || !Number.isFinite(Number(value))) return null;
  const number = Number(value);
  if (!dates[style]) return number;
  const days = Math.floor(number);
  if (days < (date1904 ? 0 : 1) || days > 2_950_000 || (!date1904 && days === 60)) return null;
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, days < 60 ? 31 : 30);
  return new Date(epoch + days * 86_400_000).toISOString().slice(0, 10);
}

function sheetRows(xml: string, limits: Limits, strings: string[], dates: boolean[], date1904: boolean) {
  const rows: Cell[][] = [];
  let omitted = 0;
  let row: Cell[] | null = null;
  let cell: RawCell | null = null;
  let next = 0;
  let capture = false;
  const overflow = () => new Error('A planilha excede o limite de leitura automática.');
  scan(xml, (tag, parent) => {
    if (is(tag, 'row') && is(parent, 'sheetData')) { row = []; next = 0; }
    if (is(tag, 'c') && row && is(parent, 'row')) {
      const letters = /^([A-Z]{1,3})\d+$/.exec(attr(tag, 'r') ?? '')?.[1];
      const column = letters ? [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1 : next;
      next = column + 1;
      cell = { column, type: attr(tag, 't'), style: Number(attr(tag, 's') ?? 0), value: '' };
    }
    if (cell && (is(tag, 'v') || (is(tag, 't') && (is(parent, 'is') || is(parent, 'r'))))) capture = true;
  }, (tag) => {
    if (is(tag, 'v') || is(tag, 't')) capture = false;
    if (is(tag, 'c') && cell && row) {
      const value = decode(cell, strings, dates, date1904);
      if (value !== null && String(value).trim()) {
        if (cell.column < limits.columns) row[cell.column] = value;
        else if (limits.strict) throw overflow();
      }
      cell = null;
    }
    if (is(tag, 'row') && row) {
      if (row.length) {
        if (rows.length < limits.rows) rows.push(row);
        else if (limits.strict) throw overflow();
        else omitted++;
      }
      row = null;
    }
  }, (value) => { if (capture && cell) cell.value += value; });
  return { rows, omitted };
}

/** Alternativa ao ExcelJS para partes OOXML com namespaces prefixados. */
export async function readXlsxXml(bytes: Buffer, limits: Limits) {
  const zip = await JSZip.loadAsync(bytes);
  const read = async (path: string) => {
    const part = zip.file(path);
    if (!part) throw new Error('Parte obrigatória ausente no arquivo XLSX.');
    return part.async('string');
  };
  const root = relationships(await read('_rels/.rels'), '/');
  const workbook = [...root.values()].find((rel) => rel.type === 'officeDocument')?.path;
  if (!workbook) throw new Error('Pasta de trabalho ausente no arquivo XLSX.');
  const rels = relationships(await read(posix.join(posix.dirname(workbook), '_rels', posix.basename(workbook) + '.rels')), workbook);
  const part = (type: string) => [...rels.values()].find((rel) => rel.type === type)?.path;
  const stylesPath = part('styles');
  const stringsPath = part('sharedStrings');
  const dates = stylesPath ? dateStyles(await read(stylesPath)) : [];
  const strings = stringsPath ? sharedStrings(await read(stringsPath)) : [];
  let date1904 = false;
  const listed: { name: string; path: string }[] = [];
  scan(await read(workbook), (tag, parent) => {
    if (is(tag, 'workbookPr')) date1904 = ['1', 'true'].includes(attr(tag, 'date1904') ?? '');
    if (!is(tag, 'sheet') || !is(parent, 'sheets') || ['hidden', 'veryHidden'].includes(attr(tag, 'state') ?? '')) return;
    const id = Object.values(tag.attributes).find((a) => a.local === 'id' && relationshipNamespaces.has(a.uri))?.value;
    const rel = id && rels.get(id);
    if (!rel) throw new Error('Relacionamento de aba ausente no arquivo XLSX.');
    if (rel.type === 'worksheet') listed.push({ path: rel.path, name: attr(tag, 'name') ?? 'Planilha' });
  });
  const sheets = [];
  let remaining = limits.rows;
  for (const { name, path } of listed) {
    const sheet = sheetRows(await read(path), limits.strict ? { ...limits, rows: remaining } : limits, strings, dates, date1904);
    remaining -= sheet.rows.length;
    sheets.push({ name, ...sheet });
  }
  return { sheets, date1904 };
}
