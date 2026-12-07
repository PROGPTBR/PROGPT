import { createHash } from 'node:crypto';

export const hashExtrato = (texto: string | Uint8Array) => createHash('sha256').update(texto).digest('hex');

function diaValido(texto: string): string {
  const data = new Date(`${texto}T12:00:00Z`);
  if (!Number.isFinite(data.getTime()) || data.toISOString().slice(0, 10) !== texto) {
    throw new Error('O extrato contém uma data inválida.');
  }
  return texto;
}

function valorValido(texto: string): number {
  if (!/^-?\d+[.,]\d{2}$/.test(texto.trim())) throw new Error('Use valores com duas casas decimais, sem separador de milhares.');
  const valor = Number(texto.trim().replace(',', '.'));
  if (valor === 0 || Math.abs(valor) >= 10 ** 12) throw new Error('O extrato contém um valor fora do limite.');
  return valor;
}

function csvColunas(linha: string): string[] {
  const campos: string[] = [];
  for (const item of linha.matchAll(/(?:^|;)("(?:[^"]|"")*"|[^;"]*)(?=;|$)/g)) {
    campos.push(item[1]!.trim().replace(/^"|"$/g, '').replace(/""/g, '"'));
  }
  return campos;
}

export function lerExtratoPersistente(texto: string, origem: 'ofx' | 'csv') {
  const linhas: { chave: string; data: string; valor: number; descricao: string }[] = [];
  if (origem === 'ofx') {
    const listas = [...texto.matchAll(/<BANKTRANLIST\s*>([\s\S]*?)<\/BANKTRANLIST\s*>/gi)];
    const contas = [...texto.matchAll(/<ACCTID>\s*([^<\r\n]+)/gi)];
    if (listas.length !== 1 || contas.length !== 1) throw new Error('Exporte um extrato OFX de uma única conta.');
    const campo = (bloco: string, nome: string) =>
      new RegExp(`<${nome}>\\s*([^<\\r\\n]+)`, 'i').exec(bloco)?.[1]?.trim() ?? '';
    if (!/^BRL$/i.test(campo(texto, 'CURDEF'))) throw new Error('Selecione um extrato em reais.');
    const conta = [campo(texto, 'BANKID'), campo(texto, 'BRANCHID'), contas[0]![1]!.trim()];
    for (const bloco of listas[0]![1]!.split(/<STMTTRN\s*>/i).slice(1)) {
      const id = campo(bloco, 'FITID');
      const data = campo(bloco, 'DTPOSTED').match(/^(\d{4})(\d{2})(\d{2})/);
      if (!id || !data) throw new Error('Cada lançamento OFX deve ter FITID e DTPOSTED.');
      linhas.push({
        chave: hashExtrato(JSON.stringify(['ofx', conta, id])),
        data: diaValido(`${data[1]}-${data[2]}-${data[3]}`),
        valor: valorValido(campo(bloco, 'TRNAMT')),
        descricao: [campo(bloco, 'NAME'), campo(bloco, 'MEMO')].filter(Boolean).join(' ').slice(0, 300),
      });
    }
  } else {
    const [cabecalho, ...registros] = texto.replace(/^\uFEFF/, '').split(/\r?\n/).filter((linha) => linha.trim());
    if (cabecalho?.trim().toLowerCase() !== 'conta;id;data;valor;descricao') {
      throw new Error('No CSV, use o cabeçalho conta;id;data;valor;descricao e o identificador original do banco.');
    }
    for (const registro of registros) {
      if (!/^(?:"(?:[^"]|"")*"|[^;"]*)(?:;(?:"(?:[^"]|"")*"|[^;"]*)){4}$/.test(registro)) {
        throw new Error('Há uma linha CSV inválida.');
      }
      const [conta, id, data, valor, descricao] = csvColunas(registro);
      if (!conta || !id || !data || !valor || descricao === undefined) throw new Error('Há um lançamento CSV incompleto.');
      linhas.push({
        chave: hashExtrato(JSON.stringify(['csv', conta, id])),
        data: diaValido(data),
        valor: valorValido(valor),
        descricao: descricao.slice(0, 300),
      });
    }
  }
  if (linhas.length < 1 || linhas.length > 5000) throw new Error('O arquivo deve conter entre 1 e 5.000 lançamentos.');
  const chaves = new Set(linhas.map(({ chave }) => chave));
  if (chaves.size !== linhas.length) throw new Error('O arquivo contém identificadores repetidos. Confira o extrato.');
  return linhas;
}
