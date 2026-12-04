export type Linha = [y: number, ...colunas: [x: number, texto: string][]];

// Gera PDFs de texto reais com posições independentes para exercitar layouts e limites.
export function gerarPdfDeTexto(paginas: Linha[][]) {
  const objetos = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${paginas.length} /Kids [${paginas.map((_, i) => `${4 + 2 * i} 0 R`).join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  ];
  paginas.forEach((linhas, i) => {
    const texto = linhas.flatMap(([y, ...colunas]) => colunas.map(([x, valor]) =>
      `BT /F1 9 Tf 1 0 0 1 ${x} ${y} Tm (${valor.replace(/[\\()]/g, '\\$&')}) Tj ET`,
    )).join('\n');
    objetos.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 640 820] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
      `<< /Length ${Buffer.byteLength(texto, 'latin1')} >>\nstream\n${texto}\nendstream`);
  });
  let corpo = '%PDF-1.4\n';
  const offsets = objetos.map((objeto, i) => {
    const offset = Buffer.byteLength(corpo, 'latin1');
    corpo += `${i + 1} 0 obj\n${objeto}\nendobj\n`;
    return offset;
  });
  const xref = Buffer.byteLength(corpo, 'latin1');
  return Buffer.from(corpo + `xref\n0 ${objetos.length + 1}\n0000000000 65535 f \n`
    + offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')
    + `trailer\n<< /Root 1 0 R /Size ${objetos.length + 1} >>\nstartxref\n${xref}\n%%EOF\n`, 'latin1');
}
