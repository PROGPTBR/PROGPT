import { createHash } from 'node:crypto';
import { get } from 'node:https';
import { gunzipSync } from 'node:zlib';

import { chaveNfseNacional, type DadosVerificadorFiscal } from '@/lib/medico/validacao-fiscal';

type DadosNota = Omit<DadosVerificadorFiscal, 'chave' | 'sha256' | 'situacao' | 'ambiente' | 'consultadaEm'>;
type FonteRestrita = {
  nota(chave: string): Promise<{ xmlGzipBase64: string; dados: DadosNota } | null>;
  eventos(chave: string): Promise<{
    chave: string;
    completa: boolean;
    situacao: 'autorizada' | 'cancelada' | 'substituida' | 'desconhecida';
  }>;
};

// As respostas da fonte são normalizadas pelo tradutor da versão oficial.
// Este ensaio aceita exclusivamente Produção Restrita, inclusive com simuladores.
export async function verificarEmProducaoRestrita(chave: string, fonte: FonteRestrita): Promise<DadosVerificadorFiscal | null> {
  if (!/^[0-9]{9}[0-9A-Z]{14}[0-9]{22}[0-9A-Z]{4}[0-9]$/.test(chave)) return null;
  try {
    const [nota, eventos] = await Promise.all([fonte.nota(chave), fonte.eventos(chave)]);
    if (!nota || eventos.chave !== chave || !eventos.completa ||
        !nota.xmlGzipBase64 || nota.xmlGzipBase64.length > 960_000) return null;
    const comprimido = Buffer.from(nota.xmlGzipBase64, 'base64');
    if (comprimido.toString('base64') !== nota.xmlGzipBase64) return null;
    const original = gunzipSync(comprimido, { maxOutputLength: 512_000 });
    if (chaveNfseNacional(original) !== chave) return null;
    return {
      ...nota.dados,
      chave,
      sha256: createHash('sha256').update(original).digest('hex'),
      situacao: eventos.situacao,
      ambiente: 'restrito',
      consultadaEm: new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

// Transporte isolado para a futura prova autorizada. A resposta bruta será
// examinada localmente para escrever o tradutor da versão efetivamente usada.
export function consultarRespostaRestrita(
  rota: 'nota' | 'eventos-sefin' | 'eventos-adn',
  chave: string,
  credencial: { pfx: Buffer; passphrase: string },
): Promise<{ status: number; corpo: Buffer }> {
  if (!/^[0-9]{9}[0-9A-Z]{14}[0-9]{22}[0-9A-Z]{4}[0-9]$/.test(chave)) {
    return Promise.reject(new Error('Chave NFS-e inválida'));
  }
  const sefin = 'https://sefin.producaorestrita.nfse.gov.br/API/SefinNacional';
  const urls = {
    nota: `${sefin}/nfse/${chave}`,
    'eventos-sefin': `${sefin}/nfse/${chave}/eventos`,
    'eventos-adn': `https://adn.producaorestrita.nfse.gov.br/contribuintes/NFSe/${chave}/Eventos`,
  };
  return new Promise((resolve, reject) => {
    const req = get(urls[rota], {
      ...credencial, minVersion: 'TLSv1.2', rejectUnauthorized: true,
      headers: { Accept: 'application/json, application/xml' },
      signal: AbortSignal.timeout(8000),
    }, (res) => {
      if (!res.statusCode || (res.statusCode >= 300 && res.statusCode < 400)) {
        res.destroy();
        reject(new Error('Resposta fiscal sem status válido ou com redirecionamento'));
        return;
      }
      const partes: Buffer[] = [];
      let tamanho = 0;
      res.on('data', (parte: Buffer) => {
        tamanho += parte.length;
        if (tamanho > 2_000_000) {
          res.destroy(new Error('Resposta fiscal excedeu o limite do ensaio'));
          return;
        }
        partes.push(parte);
      });
      res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode!, corpo: Buffer.concat(partes) }));
    });
    req.on('error', reject);
  });
}
