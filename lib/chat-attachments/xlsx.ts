import ExcelJS from 'exceljs';
import { readXlsxXml } from './xlsx-xml';

// Generic XLSX → Markdown converter for chat attachments.
//
// Walks every sheet in the workbook and emits a Markdown section per sheet:
//   # {sheetName}
//   | col1 | col2 | ... |
//   | --- | --- | --- |
//   | val1 | val2 | ... |
//
// First non-empty row of each sheet is treated as the header. Empty rows are
// skipped. Cells with formulas are rendered as their computed value
// (cell.value's `.result` for ResultValue, raw otherwise). Cells holding
// dates are formatted as ISO-8601 dates.

const MAX_ROWS_PER_SHEET = 200;   // truncation guard for huge workbooks
const MAX_COLS_PER_SHEET = 30;    // wide sheets get clipped

export async function parseXlsxToMarkdown(buf: Buffer, maxRows: number = MAX_ROWS_PER_SHEET): Promise<string> {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(Uint8Array.from(buf).buffer);
  } catch (err) {
    // O ExcelJS quebra em planilhas com certos desenhos e logotipos (caso real:
    // a planilha de pendências de honorários de um hospital, com o logo no
    // topo). O conteúdo das células está intacto: lê direto do XML.
    console.warn('[xlsx] ExcelJS falhou, lendo o XML direto:', err instanceof Error ? err.message : err);
    return parseXlsxDireto(buf, maxRows);
  }

  const sections: string[] = [];
  for (const ws of wb.worksheets) {
    if (!ws || ws.state === 'hidden' || ws.state === 'veryHidden') continue;
    const rendered = renderSheet(ws, maxRows);
    if (rendered) sections.push(rendered);
  }

  if (sections.length === 0) {
    return '_(planilha vazia ou sem células legíveis)_';
  }
  return sections.join('\n\n');
}

function renderSheet(ws: ExcelJS.Worksheet, maxRows: number = MAX_ROWS_PER_SHEET): string | null {
  const rows = collectRows(ws);
  if (rows.length === 0) return null;

  const header = rows[0]!;
  const body = rows.slice(1, maxRows + 1);
  const truncated = rows.length - 1 > maxRows;
  const colCount = Math.min(rows.reduce((largura, row) => Math.max(largura, row.length), 0), MAX_COLS_PER_SHEET);

  const out: string[] = [`# ${ws.name}`];
  const headerCells = Array.from({ length: colCount }, (_, i) => escapeCell(header[i] ?? '') || ' ');
  out.push(`| ${headerCells.join(' | ')} |`);
  out.push(`| ${headerCells.map(() => '---').join(' | ')} |`);

  for (const r of body) {
    const cells = r.slice(0, colCount).map((c) => escapeCell(c));
    while (cells.length < colCount) cells.push('');
    out.push(`| ${cells.join(' | ')} |`);
  }

  if (truncated) {
    out.push('');
    out.push(`_… ${rows.length - 1 - maxRows} linha(s) adicional(is) omitida(s)_`);
  }
  return out.join('\n');
}

/**
 * Pull each row's cell values into a string[][], dropping any rows that are
 * entirely empty. ExcelJS rows are 1-indexed; eachRow with includeEmpty
 * false handles sparse rows for us.
 */
function collectRows(ws: ExcelJS.Worksheet): string[][] {
  const rows: string[][] = [];
  ws.eachRow({ includeEmpty: false }, (row) => {
    const arr: string[] = [];
    let maxCol = 0;
    row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
      if (colNumber > MAX_COLS_PER_SHEET) return;
      if (colNumber > maxCol) maxCol = colNumber;
      arr[colNumber - 1] = formatCell(cell);
    });
    if (maxCol === 0) return;
    for (let i = 0; i < maxCol; i++) {
      if (arr[i] === undefined) arr[i] = '';
    }
    // Skip rows whose cells are all whitespace.
    if (arr.every((c) => c.trim() === '')) return;
    rows.push(arr);
  });
  return rows;
}

function formatCell(cell: ExcelJS.Cell): string {
  const v = cell.value;
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object' && 'richText' in v) return v.richText.map((r) => r.text).join('');
  // Formula cells expose `{ formula, result }`.
  const maybeResult = (v as { result?: unknown }).result;
  if (maybeResult !== undefined && maybeResult !== null) {
    if (typeof maybeResult === 'object' && 'text' in (maybeResult as object)) {
      return String((maybeResult as { text: unknown }).text ?? '');
    }
    return String(maybeResult);
  }
  // Rich text / hyperlink.
  const maybeText = (v as { text?: unknown }).text;
  if (typeof maybeText === 'string') return maybeText;
  return '';
}

function escapeCell(s: string): string {
  // Keep markdown tables readable: collapse newlines, escape pipes.
  return s.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim();
}

/** Alternate reader for valid ZIP packages ExcelJS cannot decode. */
export async function parseXlsxDireto(buf: Buffer, maxRows: number = MAX_ROWS_PER_SHEET): Promise<string> {
  const { sheets } = await readXlsxXml(buf, { columns: MAX_COLS_PER_SHEET, rows: maxRows + 1 });
  const sections = sheets.filter((sheet) => sheet.rows.length).map(({ name, rows, omitted }) => {
    const width = Math.max(...rows.map((row) => row.length));
    const format = (row: (string | number | null)[]) =>
      `| ${Array.from({ length: width }, (_, i) => escapeCell(String(row[i] ?? '')) || ' ').join(' | ')} |`;
    const out = [`# ${name}`, format(rows[0]!), `| ${Array.from({ length: width }, () => '---').join(' | ')} |`, ...rows.slice(1).map(format)];
    if (omitted) out.push('', `_… ${omitted} linha(s) adicional(is) omitida(s)_`);
    return out.join('\n');
  });
  return sections.join('\n\n') || '_(planilha vazia ou sem células legíveis)_';
}
