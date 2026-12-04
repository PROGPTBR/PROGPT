import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { parseXlsxDireto, parseXlsxToMarkdown } from '@/lib/chat-attachments/xlsx';
import { classificarDocumento, dataDocumento, valorDocumento } from '@/lib/medico/documento-leitura';
import { lerDocumentoTabular, lerDocumentoXlsx } from '@/lib/medico/documento-xlsx';
import { DemonstrativoSchema } from '@/lib/medico/types';
import { linhaDemonstrativoComEvidencia } from '@/lib/medico/extrair';

describe('leitura de documentos médicos', () => {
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
