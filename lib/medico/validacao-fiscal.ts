import { createHash } from 'node:crypto';
import { SaxesParser } from 'saxes';
import { z } from 'zod';
import { hojeEmBrasilia } from '@/lib/vitrine/datas';
import { normalizarDocumento, dataDocumento } from './documento-leitura';
import { medicoEhPiloto } from './pilotos';
import { isValidCnpj, normalizarCnpj } from '@/lib/validators/cnpj';

// TSIdNFSe 1.02 sem o prefixo NFS. O padrão também admite as chaves numéricas 1.01.
const chaveNacional = /^[0-9]{9}[0-9A-Z]{14}[0-9]{22}[0-9A-Z]{4}[0-9]$/;
const retorno = z.object({
  chave: z.string().regex(chaveNacional), sha256: z.string().regex(/^[a-f0-9]{64}$/),
  situacao: z.enum(['autorizada', 'cancelada', 'substituida', 'desconhecida']),
  ambiente: z.enum(['producao', 'restrito']),
  consultadaEm: z.string().datetime({ offset: true }),
  emitenteCnpj: z.string().refine(isValidCnpj).transform(normalizarCnpj),
  tomadorCnpj: z.string().refine(isValidCnpj).transform(normalizarCnpj),
  tomadorRazaoSocial: z.string().min(1).max(300), numero: z.string().regex(/^\d{1,13}$/),
  emitidaEm: z.string().refine((s) => dataDocumento(s) === s),
  brutoCentavos: z.number().int().positive(), liquidoCentavos: z.number().int().positive(),
});

export function verificadorFiscalConfigurado() {
  try {
    const url = new URL(process.env.AREA_MEDICA_VALIDACAO_FISCAL_URL ?? '');
    return !!process.env.AREA_MEDICA_VALIDACAO_FISCAL_TOKEN?.trim()
      && url.protocol === 'https:' && !url.username && !url.password;
  } catch { return false; }
}

export function chaveNfseNacional(xml: Buffer): string | null {
  if (xml.length < 1 || xml.length > 512_000) return null;
  const parser = new SaxesParser({ xmlns: true });
  const pilha: { local: string; uri: string }[] = [];
  const chaves: string[] = [];
  let invalido = false;
  parser.on('doctype', () => { invalido = true; });
  parser.on('opentag', (tag) => {
    pilha.push(tag);
    if (pilha.length === 2 && pilha[0]?.local === 'NFSe' && pilha[0].uri === 'http://www.sped.fazenda.gov.br/nfse'
        && tag.local === 'infNFSe' && tag.uri === pilha[0].uri) {
      const atributo = tag.attributes.Id?.value;
      if (atributo?.startsWith('NFS') && chaveNacional.test(atributo.slice(3))) chaves.push(atributo.slice(3));
      else invalido = true;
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
    const idade = Date.now() - Date.parse(verificada.consultadaEm);
    if (verificada.ambiente !== 'producao' || !Number.isFinite(idade) || idade < -5_000 || idade > 120_000) {
      return { ok: false, motivo: 'O verificador não confirmou a situação atual em produção.' } as const;
    }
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
    return { ok: true, dados: verificada, fonte: url.origin } as const;
  } catch {
    return { ok: false, motivo: 'Não foi possível confirmar a autenticidade fiscal nesta rodada.' } as const;
  }
}
