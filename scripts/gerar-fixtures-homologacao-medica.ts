import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  extratoSintetico, PDF_NFSE_SINTETICO, XML_NFSE_INVALIDO, XML_NFSE_SINTETICO,
} from '../tests/fixtures/medico/faturamento-sintetico';

async function gerar() {
  const [pasta, data] = process.argv.slice(2);
  if (!pasta || !data || !/^\d{4}-\d{2}-\d{2}$/.test(data)) {
    throw new Error('Informe uma pasta nova e a data simulada em AAAA-MM-DD.');
  }
  const dia = new Date(`${data}T12:00:00Z`);
  if (!Number.isFinite(dia.getTime()) || dia.toISOString().slice(0, 10) !== data) throw new Error('Data inválida.');
  await mkdir(pasta);
  const arquivos = [
    ['nota-ficticia.pdf', PDF_NFSE_SINTETICO],
    ['nota-sem-validade-fiscal.xml', XML_NFSE_SINTETICO],
    ['anexo-invalido.xml', XML_NFSE_INVALIDO],
    ['extrato-00-tarifa.csv', extratoSintetico(data, 'tarifa', -10)],
    ['extrato-01-parcela-2000.csv', extratoSintetico(data, 'parcela-1', 2000)],
    ['extrato-02-quitacao-5000.csv', extratoSintetico(data, 'parcela-2', 5000)],
  ] as const;
  for (const [nome, conteudo] of arquivos) await writeFile(join(pasta, nome), conteudo, { flag: 'wx' });
}

gerar().catch((erro: Error) => {
  console.error(erro.message);
  process.exitCode = 1;
});
