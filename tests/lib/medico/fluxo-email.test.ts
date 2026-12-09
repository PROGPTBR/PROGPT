import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cabecalhosDeResposta, referenciasOutbox } from '@/lib/medico/correlacao-email';
import { chaveNfseNacional, validarNfseNacional } from '@/lib/medico/validacao-fiscal';
import { rodadaDeEnvio } from '@/lib/medico/faturamento-automatico';
import { CNPJ_NUMERICO_SINTETICO, CNPJ_ALFANUMERICO_SINTETICO, CNPJ_INVALIDO_SINTETICO } from '../../fixtures/medico/cnpj-sintetico';

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const a = 'ec393dc4-8020-40a2-afd4-b2ad0b96de10';
const b = '7d35a7dc-975c-4297-93c2-31a2a7146ada';
const chave = '1'.repeat(50);
const xml = Buffer.from(`<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse"><infNFSe Id="NFS${chave}"/></NFSe>`);
const esperado = { emitente: CNPJ_NUMERICO_SINTETICO, tomador: CNPJ_ALFANUMERICO_SINTETICO, razao: 'Hospital Fictício', total: 100, pedidoEm: '2026-01-01' };

describe('automação de e-mail sem acesso externo', () => {
  it('usa a referência da resposta direta e rejeita referências conflitantes no assunto', () => {
    expect(referenciasOutbox(`Re: [2B-${a}]`, cabecalhosDeResposta({ 'In-Reply-To': `<${b}@2bsupply.ia.br>` }))).toEqual([b]);
    expect(referenciasOutbox(`Re: [2B-${a}]`, { references: `<${b}@2bsupply.ia.br>` })).toEqual([]);
  });
  it('separa a chave extraída da autenticação fiscal e rejeita XML adulterado ou nota cancelada', async () => {
    expect(chaveNfseNacional(xml)).toBe(chave);
    expect(chaveNfseNacional(Buffer.concat([Buffer.from('<!DOCTYPE NFSe>'), xml]))).toBeNull();
    expect(await validarNfseNacional(a, xml, esperado)).toMatchObject({ ok: false });
    vi.stubEnv('AREA_MEDICA_AUTOMACOES_PILOTOS', a);
    vi.stubEnv('AREA_MEDICA_VALIDACAO_FISCAL_URL', 'https://test.example.invalid/fiscal');
    vi.stubEnv('AREA_MEDICA_VALIDACAO_FISCAL_TOKEN', 'ficticio');
    const dados = {
      chave, sha256: createHash('sha256').update(xml).digest('hex'), situacao: 'autorizada',
      ambiente: 'producao', consultadaEm: new Date().toISOString(),
      emitenteCnpj: esperado.emitente, tomadorCnpj: esperado.tomador, tomadorRazaoSocial: esperado.razao,
      numero: '123', emitidaEm: '2026-01-02', brutoCentavos: 10000, liquidoCentavos: 8500,
    };
    const fetch = vi.fn(async () => Response.json(dados));
    vi.stubGlobal('fetch', fetch);
    expect(await validarNfseNacional(b, xml, esperado)).toMatchObject({ ok: false });
    expect(await validarNfseNacional(a, xml, { ...esperado, emitente: CNPJ_INVALIDO_SINTETICO })).toMatchObject({ ok: false });
    expect(fetch).not.toHaveBeenCalled();
    expect(await validarNfseNacional(a, xml, esperado)).toMatchObject({ ok: true });
    expect(fetch.mock.calls).toHaveLength(1);
    expect(await validarNfseNacional(a, xml, { ...esperado, tomador: CNPJ_NUMERICO_SINTETICO })).toMatchObject({ ok: false });
    expect(await validarNfseNacional(a, xml, { ...esperado, emitente: CNPJ_ALFANUMERICO_SINTETICO })).toMatchObject({ ok: false });
    expect(await validarNfseNacional(a, Buffer.concat([xml, Buffer.from('\n')]), esperado)).toMatchObject({ ok: false });
    dados.situacao = 'cancelada';
    expect(await validarNfseNacional(a, xml, esperado)).toMatchObject({ ok: false, motivo: expect.stringContaining('cancelada') });
    dados.ambiente = 'restrito';
    expect(await validarNfseNacional(a, xml, esperado)).toMatchObject({ ok: false, motivo: expect.stringContaining('produção') });
    dados.ambiente = 'producao';
    dados.consultadaEm = new Date(Date.now() - 180_000).toISOString();
    expect(await validarNfseNacional(a, xml, esperado)).toMatchObject({ ok: false, motivo: expect.stringContaining('atual') });
  });
  it('aceita letras somente nas posições alfanuméricas definidas no XSD 1.02', () => {
    const nfse = (id: string) => Buffer.from(`<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse"><infNFSe Id="NFS${id}"/></NFSe>`);
    const alfa = '123456789' + 'QATESTAB000084' + '1'.repeat(22) + 'AB12' + '3';
    expect(chaveNfseNacional(nfse(alfa))).toBe(alfa);
    expect(chaveNfseNacional(nfse('A' + alfa.slice(1)))).toBeNull();
    expect(chaveNfseNacional(nfse(alfa.slice(0, -1) + 'A'))).toBeNull();
    expect(chaveNfseNacional(nfse(alfa.toLowerCase()))).toBeNull();
  });
  it('limita lembretes e não reenvia entregas incertas', () => {
    const t = { id: a, acao: 'lembrete_contador' as const, rodada: 1, status: 'enviado', enviado_em: '2026-11-01T15:00:00Z' };
    expect(rodadaDeEnvio([t], 7, 3, '2026-11-07')).toBeNull();
    expect(rodadaDeEnvio([t], 7, 3, '2026-11-08')).toBe(2);
    expect(rodadaDeEnvio([t], 7, 1, '2026-11-09')).toBeNull();
    expect(rodadaDeEnvio([{ ...t, status: 'revisao' }], 7, 3, '2026-11-09')).toBeNull();
  });
});
