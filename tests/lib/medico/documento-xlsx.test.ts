import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { parseXlsxDireto, parseXlsxToMarkdown } from '@/lib/chat-attachments/xlsx';
import { classificarDocumento, dataDocumento, valorDocumento } from '@/lib/medico/documento-leitura';
import { lerDocumentoTabular, lerDocumentoXlsx } from '@/lib/medico/documento-xlsx';
import { DemonstrativoSchema } from '@/lib/medico/types';
import { linhaDemonstrativoComEvidencia } from '@/lib/medico/extrair';

describe('leitura de documentos médicos', () => {
  it('sugere somente dados explícitos do hospital e pede conferência quando o total diverge', () => {
    const leitura = lerDocumentoTabular([
      '# Cirurgias realizadas',
      '| Hospital | Hospital Itaipu |',
      '| CNPJ do hospital | 11.222.333/0001-81 |',
      '| Razão social do hospital | Hospital Itaipu S.A. |',
      '| E-mail do hospital | financeiro@example.invalid |',
      '| Identificador | Paciente | Data | Procedimento | Valor previsto |',
      '| Guia-1 | Pessoa Fictícia | 03/11/2026 | Procedimento A | 100 |',
      '| Total previsto | | | | 200 |',
    ].join('\n'));
    expect(leitura?.hospitalSugerido).toEqual({ cnpj: '11222333000181', razaoSocial: 'Hospital Itaipu S.A.' });
    expect(leitura?.motivo).toContain('total declarado na planilha diverge');
  });

  it('extrai exatamente os cinco procedimentos do original reproduzido em produção', async () => {
    const bytes = await readFile('tests/fixtures/medico/01_planilha_cirurgias_teste.xlsx');
    expect(bytes.length).toBe(4367);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe('74b273b2e48996bb257ea1332be663e990b0a111717a15b7724ca2369a6db0dc');
    const leitura = await lerDocumentoXlsx(bytes);
    expect(leitura).toMatchObject({ tipo: 'cirurgias', motivo: null });
    expect(leitura.linhas.map((l) => [l.registro, l.paciente, l.data, l.procedimento, l.previsto])).toEqual([
      ['TESTE-001', 'Paciente Teste 01', '2026-11-03', 'Artroscopia de joelho', 2500],
      ['TESTE-002', 'Paciente Teste 02', '2026-11-06', 'Artroscopia de ombro', 2000],
      ['TESTE-003', 'Paciente Teste 03', '2026-11-12', 'Reconstrução ligamentar', 2500],
      ['TESTE-004', 'Paciente Teste 04', '2026-11-19', 'Osteossíntese de rádio', 1800],
      ['TESTE-005', 'Paciente Teste 05', '2026-11-25', 'Retirada de material de síntese', 1200],
    ]);
    expect(leitura.linhas.reduce((total, linha) => total + linha.previsto!, 0)).toBe(10_000);
    expect(leitura.linhas.every((l) => l.hospital === 'Hospital Itaipu' && l.competencia === '11/2026')).toBe(true);
    const markdown = await parseXlsxToMarkdown(bytes);
    expect(markdown).toContain('| TOTAL PREVISTO |');
    expect(markdown).toContain('SIMULAÇÃO');
    expect(lerDocumentoTabular(markdown)).toEqual(leitura);
  });

  it('segue a ordem e a visibilidade das abas mesmo quando os caminhos são personalizados', async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('Primeira & visível').addRow(['Texto', 'Valor']);
    wb.addWorksheet('Oculta', { state: 'veryHidden' }).addRow(['Não exportar', 10]);
    wb.addWorksheet('Segunda visível').addRow(['Outro', 200]);
    const zip = await JSZip.loadAsync(Buffer.from(await wb.xlsx.writeBuffer()));
    const relPath = 'xl/_rels/workbook.xml.rels';
    const rel = (await zip.file(relPath)!.async('string'))
      .replace('Target="worksheets/sheet1.xml"', 'Target="/xl/custom/z.xml"')
      .replace('Target="worksheets/sheet3.xml"', 'Target="custom/a.xml"');
    zip.file(relPath, rel);
    zip.file('xl/custom/z.xml', await zip.file('xl/worksheets/sheet1.xml')!.async('string'));
    zip.file('xl/custom/a.xml', await zip.file('xl/worksheets/sheet3.xml')!.async('string'));
    zip.remove('xl/worksheets/sheet1.xml');
    zip.remove('xl/worksheets/sheet3.xml');
    const text = await parseXlsxDireto(await zip.generateAsync({ type: 'nodebuffer' }));
    expect(text).toMatch(/# Primeira & visível[\s\S]*# Segunda visível/);
    expect(text).toContain('| Outro | 200 |');
    expect(text).not.toContain('Não exportar');
  });

  it('deixa incompleto para conferência um identificador sozinho após a totalização', async () => {
    const wb = new ExcelJS.Workbook();
    const a = wb.addWorksheet('Cirurgias realizadas');
    a.addRows([['Guia', 'Paciente', 'Data', 'Procedimento', 'Valor previsto'],
      ['G-10', 'Pessoa Exemplo', '03/11/2026', 'Ato A', 100], ['TOTAL PREVISTO', '', '', '', 100], ['G-11']]);
    const leitura = await lerDocumentoXlsx(Buffer.from(await wb.xlsx.writeBuffer()));
    expect(leitura.linhas.map((l) => l.registro)).toEqual(['G-10', 'G-11']);
    expect(leitura.motivo).toContain('linhas sem dados');
  });

  it('lê XLSX binário com capa, abas múltiplas, cabeçalhos alternativos e datas nativas', async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('Capa').addRow(['Relatório mensal']);
    const a = wb.addWorksheet('Cirurgias realizadas');
    a.addRow(['Relatório de produção']);
    a.addRow(['ID procedimento', 'Paciente', 'Data da cirurgia', 'Hospital', 'Procedimento', 'Competência', 'Valor previsto (R$)', 'Situação']);
    a.addRows([
      ['G-1', 'Ana Exemplo', new Date('2025-08-01'), 'Hospital Exemplo', 'Procedimento A', '08/2025', 2500, 'Realizada'],
      ['G-2', 'Bia Exemplo', '02/08/2025', 'Hospital Exemplo', 'Procedimento B', '08/2025', 'R$ 2.500,00', 'Realizada'],
      ['G-3', 'Cris Exemplo', '2025/8/3', 'Hospital Exemplo', 'Procedimento C', '08/2025', '2,000.00', 'Realizada'],
      ['', '', '', '', 'TOTAL', '', 7000, ''],
    ]);
    const b = wb.addWorksheet('Segunda unidade');
    b.addRows([
      ['Unidade', 'Hospital Exemplo'],
      ['Competência', '08/2025'],
      ['Guia', 'Beneficiário', 'Dt. procedimento', 'Descrição', 'Valor estimado'],
      ['G-4', 'Dani Exemplo', '04-08-2025', 'Procedimento D', { formula: '750*2', result: 1500 }],
      ['G-5', 'Eva Exemplo', new Date('2025-08-05'), 'Procedimento E', '1.500,00'],
    ]);
    const bytes = Buffer.from(await wb.xlsx.writeBuffer());
    const leitura = await lerDocumentoXlsx(bytes);
    expect(leitura).toMatchObject({ tipo: 'cirurgias', motivo: null });
    expect(leitura.linhas.map((l) => [l.registro, l.data, l.previsto])).toEqual([
      ['G-1', '2025-08-01', 2500], ['G-2', '2025-08-02', 2500], ['G-3', '2025-08-03', 2000],
      ['G-4', '2025-08-04', 1500], ['G-5', '2025-08-05', 1500],
    ]);
    expect(leitura.linhas.reduce((n, l) => n + l.previsto!, 0)).toBe(10_000);
    expect(leitura.linhas.every((l) => l.hospital === 'Hospital Exemplo' && l.competencia === '08/2025' && l.autorizado === null)).toBe(true);
    const viaManual = lerDocumentoTabular(await parseXlsxToMarkdown(bytes));
    expect(viaManual?.linhas.map((l) => l.previsto)).toEqual([2500, 2500, 2000, 1500, 1500]);
  });

  it('usa o calendário do workbook para séries em colunas de data', async () => {
    const wb = new ExcelJS.Workbook();
    wb.properties.date1904 = true;
    const ws = wb.addWorksheet('Cirurgias');
    ws.addRows([['Beneficiário', 'Data', 'Descrição', 'Valor previsto'], ['Ana Exemplo', 44408, 'Procedimento A', 44408]]);
    const rodada = await lerDocumentoXlsx(Buffer.from(await wb.xlsx.writeBuffer()));
    expect(rodada.linhas[0]).toMatchObject({ data: '2025-08-01', previsto: 44408 });
    ws.getCell('B2').value = new Date('2025-08-01T00:00:00Z');
    ws.getCell('D2').numFmt = '#,##0.00';
    const fallback = await parseXlsxDireto(Buffer.from(await wb.xlsx.writeBuffer()));
    expect(fallback).toContain('| Ana Exemplo | 2025-08-01 | Procedimento A | 44408 |');
    expect(dataDocumento('31/02/2025')).toBeNull();
    expect(valorDocumento('não informado')).toBeNull();
  });

  it('mantém arquivo vazio ou inválido fora do cadastro', async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('Vazio');
    await expect(lerDocumentoXlsx(Buffer.from(await wb.xlsx.writeBuffer()))).resolves.toMatchObject({ tipo: 'desconhecido', linhas: [], motivo: expect.any(String) });
    await expect(lerDocumentoXlsx(Buffer.from('não é XLSX'))).rejects.toThrow();
  });

  it('preserva células quando os atributos do XML da planilha mudam de ordem', async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('Procedimentos').addRows([['Paciente', 'Valor'], ['Ana Exemplo', 100]]);
    const zip = await JSZip.loadAsync(Buffer.from(await wb.xlsx.writeBuffer()));
    const planilha = 'xl/worksheets/sheet1.xml';
    const xml = await zip.file(planilha)!.async('string');
    zip.file(planilha, xml.replace(/<c r="([^"]+)"([^>]*?)>/g, (_, ref, attrs) => `<c ${attrs.trim() || 't="n"'} r="${ref}">`));
    const buf = await zip.generateAsync({ type: 'nodebuffer' });
    await expect(parseXlsxDireto(buf)).resolves.toContain('| Ana Exemplo | 100 |');
    await expect(parseXlsxToMarkdown(buf)).resolves.toContain('| Ana Exemplo | 100 |');
  });

  it.each([
    ['Cirurgias realizadas', 'cirurgias'],
    ['Demonstrativo de honorários autorizados para faturamento', 'autorizacao'],
    ['Demonstrativo complementar', 'complementar'],
    ['NFS-e Nota Fiscal de Serviços', 'nota'],
    ['Comprovante de pagamento', 'comprovante'],
    ['Olá. São cinco procedimentos, total R$ 10.000,00', 'desconhecido'],
  ])('classifica %s', (texto, tipo) => expect(classificarDocumento(texto)).toBe(tipo));

  it('rejeita registros incompletos e totais sem evidência da linha', () => {
    const fake = { paciente: 'null', data: null, procedimento: '', valor: null, convenio: '' };
    const linha = { paciente: 'Ana Exemplo', data: '2025-08-01', procedimento: 'Procedimento A', valor: 2500, convenio: '' };
    expect(DemonstrativoSchema.safeParse({ hospital_id: '12345678-1111-4111-8111-123456789abc', recebido_em: '2025-09-01', itens: [fake] }).success).toBe(false);
    expect(linhaDemonstrativoComEvidencia(linha, 'Foram 5 cirurgias. Total: R$ 10.000,00.')).toBe(false);
    expect(linhaDemonstrativoComEvidencia(linha, '01/08/2025 | Ana Exemplo | Procedimento A | R$ 2.500,00')).toBe(true);
  });
});
