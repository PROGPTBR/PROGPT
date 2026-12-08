import { createHash } from 'node:crypto';
import { SaxesParser } from 'saxes';
import { z } from 'zod';
import { hojeEmBrasilia } from '@/lib/vitrine/datas';
import { normalizarDocumento, dataDocumento } from './documento-leitura';
import { medicoEhPiloto } from './pilotos';
import { isValidCnpj, normalizarCnpj } from '@/lib/validators/cnpj';

const retorno = z.object({
  chave: z.string().regex(/^\d{50}$/), sha256: z.string().regex(/^[a-f0-9]{64}$/),
  situacao: z.enum(['autorizada', 'cancelada', 'substituida', 'desconhecida']),
  emitenteCnpj: z.string().refine(isValidCnpj).transform(normalizarCnpj),
  tomadorCnpj: z.string().refine(isValidCnpj).transform(normalizarCnpj),
  tomadorRazaoSocial: z.string().min(1).max(300), numero: z.string().regex(/^\d{1,13}$/),
  emitidaEm: z.string().refine((s) => dataDocumento(s) === s),
  brutoCentavos: z.number().int().positive(), liquidoCentavos: z.number().int().positive(),
});

export function chaveNfseNacional(xml: Buffer): string | null {
  if (xml.length < 1 || xml.length > 512_000) return null;
  const parser = new SaxesParser({ xmlns: true });
  const pilha: string[] = [];
  const chaves: string[] = [];
  let invalido = false;
  parser.on('doctype', () => { invalido = true; });
  parser.on('opentag', (tag) => {
    pilha.push(tag.local);
    if (pilha.length === 2 && pilha[0] === 'NFSe' && tag.local === 'infNFSe' && tag.uri === 'http://www.sped.fazenda.gov.br/nfse') {
      const atributo = tag.attributes.Id?.value;
      if (atributo && /^NFS\d{50}$/.test(atributo)) chaves.push(atributo.slice(3));
    }
  });
  parser.on('closetag', () => { pilha.pop(); });
  try { parser.write(new TextDecoder('utf-8', { fatal: true }).decode(xml)).close(); }
  catch { return null; }
  return !invalido && chaves.length === 1 ? chaves[0]! : null;
}

export async function validarNfseNacional(userId: string, xml: Buffer, esperado: {
  emitente: string; tomador: string; razao: string; total: number; pedidoEm: string;
}) {
  if (!medicoEhPiloto(userId)) return { ok: false, motivo: 'Validação fiscal automática indisponível para esta conta.' } as const;
  if (!isValidCnpj(esperado.emitente) || !isValidCnpj(esperado.tomador) || !esperado.razao.trim()) {
    return { ok: false, motivo: 'Regularize a identificação fiscal da empresa médica e do hospital.' } as const;
  }
  const chave = chaveNfseNacional(xml);
  const destino = process.env.AREA_MEDICA_VALIDACAO_FISCAL_URL;
  const token = process.env.AREA_MEDICA_VALIDACAO_FISCAL_TOKEN;
  if (!chave || !destino || !token) return { ok: false, motivo: 'Validação fiscal automática indisponível para este original.' } as const;
  try {
    const url = new URL(destino);
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Configuração fiscal inválida');
    const response = await fetch(url, {
      method: 'POST', body: JSON.stringify({ chave }), redirect: 'error', cache: 'no-store',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error('Verificador indisponível');
    const verificada = retorno.parse(await response.json());
    if (verificada.chave !== chave) return { ok: false, motivo: 'O verificador retornou outra chave fiscal.' } as const;
    if (verificada.situacao !== 'autorizada') {
      return { ok: false, chave, situacao: verificada.situacao, motivo: `Situação informada pelo verificador fiscal: ${verificada.situacao}.` } as const;
    }
    if (verificada.sha256 !== createHash('sha256').update(xml).digest('hex') ||
      verificada.emitenteCnpj !== normalizarCnpj(esperado.emitente) || verificada.tomadorCnpj !== normalizarCnpj(esperado.tomador) ||
      normalizarDocumento(verificada.tomadorRazaoSocial) !== normalizarDocumento(esperado.razao) ||
      verificada.brutoCentavos !== Math.round(esperado.total * 100) || verificada.liquidoCentavos > verificada.brutoCentavos ||
      verificada.emitidaEm < esperado.pedidoEm || verificada.emitidaEm > hojeEmBrasilia()) {
      return { ok: false, motivo: 'O original ou os dados retornados pelo verificador divergem da solicitação.' } as const;
    }
    return { ok: true, dados: verificada } as const;
  } catch {
    return { ok: false, motivo: 'Não foi possível confirmar a autenticidade fiscal nesta rodada.' } as const;
  }
}
