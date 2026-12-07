import ExcelJS from 'exceljs';
import { NextResponse } from 'next/server';

import { medicoOuErro } from '@/lib/medico/acesso-servidor';
import { linhasDaConciliacao } from '@/lib/medico/conciliacao-visao';
import { carregarEstado } from '@/lib/medico/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const usuario = await medicoOuErro();
  if (usuario instanceof NextResponse) return usuario;
  const estado = await carregarEstado(usuario.id);
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Conciliação');
  sheet.columns = [
    { header: 'Hospital', key: 'Hospital', width: 24 }, { header: 'Identificador', key: 'Identificador', width: 18 },
    { header: 'Paciente', key: 'Paciente', width: 24 }, { header: 'Procedimento', key: 'Procedimento', width: 34 },
    { header: 'Data da cirurgia', key: 'Data da cirurgia', width: 16 }, { header: 'Competência da cirurgia', key: 'Competência da cirurgia', width: 20 },
    { header: 'Competência do demonstrativo', key: 'Competência do demonstrativo', width: 24 }, { header: 'Valor previsto', key: 'Valor previsto', width: 16 },
    { header: 'Valor autorizado', key: 'Valor autorizado', width: 18 }, { header: 'Diferença', key: 'Diferença', width: 14 },
    { header: 'Situação', key: 'Situação', width: 28 },
  ];
  for (const linha of linhasDaConciliacao(estado)) sheet.addRow({
    Hospital: linha.hospital, Identificador: linha.identificador, Paciente: linha.paciente, Procedimento: linha.procedimento,
    'Data da cirurgia': linha.data, 'Competência da cirurgia': linha.competencia_cirurgia,
    'Competência do demonstrativo': linha.competencia_demonstrativo, 'Valor previsto': linha.previsto,
    'Valor autorizado': linha.autorizado, Diferença: linha.diferenca, Situação: linha.situacao,
  });
  sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F766E' } };
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  sheet.autoFilter = { from: 'A1', to: 'K1' };
  ['H', 'I', 'J'].forEach((coluna) => { sheet.getColumn(coluna).numFmt = 'R$ #,##0.00'; });
  const bytes = await workbook.xlsx.writeBuffer();
  return new NextResponse(Buffer.from(bytes), { headers: {
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': 'attachment; filename="conciliacao-honorarios.xlsx"',
    'Cache-Control': 'private, no-store',
  } });
}
