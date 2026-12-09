import { gerarPdfDeTexto } from './pdf-texto';

export const CHAVE_NFSE_SINTETICA = '9'.repeat(50);
export const XML_NFSE_SINTETICO = Buffer.from(
  `<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse"><infNFSe Id="NFS${CHAVE_NFSE_SINTETICA}"/></NFSe>`,
);
export const XML_NFSE_INVALIDO = Buffer.from('<NFSe><infNFSe>');
export const PDF_NFSE_SINTETICO = gerarPdfDeTexto([[
  [770, [42, 'Nota Fiscal de Serviços Eletrônica']],
  [730, [42, 'Valor total da nota: R$ 7.000,00']],
]]);

export function extratoSintetico(data: string, id: string, valor: number) {
  return `conta;id;data;valor;descricao\nHML-SINTETICA;${id};${data};${valor.toFixed(2)};Liquidação fictícia ${id}\n`;
}
