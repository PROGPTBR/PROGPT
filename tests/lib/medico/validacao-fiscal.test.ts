import { createHash, randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hojeEmBrasilia } from '@/lib/vitrine/datas';
import { validarNfseNacional } from '@/lib/medico/validacao-fiscal';
import { CNPJ_NUMERICO_SINTETICO, CNPJ_ALFANUMERICO_SINTETICO } from '../../fixtures/medico/cnpj-sintetico';
import { XML_NFSE_SINTETICO, CHAVE_NFSE_SINTETICA } from '../../fixtures/medico/faturamento-sintetico';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('contrato do verificador independente', () => {
  const medico = randomUUID();
  const hoje = hojeEmBrasilia();
  const esperado = {
    emitente: CNPJ_NUMERICO_SINTETICO, emitenteRazao: 'Prestador fictício',
    tomador: CNPJ_ALFANUMERICO_SINTETICO, razao: 'Hospital fictício',
    total: 7000, referencia: '11/2026', pedidoEm: hoje,
  };
  function configurar(resposta = {}) {
    vi.stubEnv('AREA_MEDICA_AUTOMACOES_PILOTOS', medico);
    vi.stubEnv('AREA_MEDICA_VALIDACAO_FISCAL_URL', 'https://fiscal.example.test/consulta');
    vi.stubEnv('AREA_MEDICA_VALIDACAO_FISCAL_TOKEN', 'token-ficticio');
    const fetch = vi.fn(async () => Response.json({
      chave: CHAVE_NFSE_SINTETICA, sha256: createHash('sha256').update(XML_NFSE_SINTETICO).digest('hex'),
      ambiente: 'producao', situacao: 'autorizada', consultadaEm: new Date().toISOString(),
      numero: '321', emitidaEm: hoje, emitenteCnpj: esperado.emitente, tomadorCnpj: esperado.tomador,
      prestadorRazaoSocial: 'Prestador fictício', tomadorRazaoSocial: 'Hospital fictício',
      competencia: '2026-11-01', codigoVerificacao: 'CODIGO-FICTICIO',
      brutoCentavos: 700000, liquidoCentavos: 680000, retencoesCentavos: 15000, outrasDeducoesCentavos: 5000,
      ...resposta,
    }));
    vi.stubGlobal('fetch', fetch);
    return fetch;
  }

  it('distingue o valor autorizado do líquido e só envia a chave ao verificador', async () => {
    const fetch = configurar();
    expect(await validarNfseNacional(medico, XML_NFSE_SINTETICO, esperado)).toMatchObject({
      ok: true, dados: { brutoCentavos: 700000, liquidoCentavos: 680000, retencoesCentavos: 15000 },
    });
    expect(fetch).toHaveBeenCalledWith(expect.any(URL), expect.objectContaining({
      body: JSON.stringify({ chave: CHAVE_NFSE_SINTETICA }), redirect: 'error',
    }));
  });

  it.each([
    { competencia: '2026-10-01' }, { retencoesCentavos: 10000 }, { situacao: 'cancelada' },
    { situacao: 'substituida' }, { tomadorCnpj: CNPJ_NUMERICO_SINTETICO },
    { prestadorRazaoSocial: 'Outra empresa fictícia' }, { sha256: '0'.repeat(64) },
  ])('retém resultados inconsistentes %j', async (resposta) => {
    configurar(resposta);
    expect(await validarNfseNacional(medico, XML_NFSE_SINTETICO, esperado)).toMatchObject({
      ok: false, inconsistente: true,
    });
  });
});
