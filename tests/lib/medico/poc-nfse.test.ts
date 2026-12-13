import { createHash, randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { afterEach, expect, it, vi } from 'vitest';
import { verificarEmProducaoRestrita } from '../../../ops/producao-medico/poc-nfse/adaptador';
import { validarNfseNacional } from '@/lib/medico/validacao-fiscal';
import { hojeEmBrasilia } from '@/lib/vitrine/datas';
import { CHAVE_NFSE_SINTETICA, XML_NFSE_SINTETICO } from '../../fixtures/medico/faturamento-sintetico';
import { CNPJ_ALFANUMERICO_SINTETICO, CNPJ_NUMERICO_SINTETICO } from '../../fixtures/medico/cnpj-sintetico';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const chave = CHAVE_NFSE_SINTETICA;
const xml = Buffer.concat([XML_NFSE_SINTETICO, Buffer.from('\r\n')]);
const dados = {
  emitenteCnpj: CNPJ_NUMERICO_SINTETICO, tomadorCnpj: CNPJ_ALFANUMERICO_SINTETICO,
  tomadorRazaoSocial: 'Hospital fictício', numero: '21', emitidaEm: hojeEmBrasilia(),
  brutoCentavos: 700000, liquidoCentavos: 680000,
};
const fonte = (situacao: 'autorizada' | 'cancelada' | 'substituida', completa = true) => ({
  nota: async () => ({ xmlGzipBase64: gzipSync(xml).toString('base64'), dados }),
  eventos: async () => ({ chave, completa, situacao }),
});

it.each(['autorizada', 'cancelada', 'substituida'] as const)('preserva os bytes e a situação %s', async (situacao) => {
  expect(await verificarEmProducaoRestrita(chave, fonte(situacao))).toMatchObject({
    ...dados, situacao, ambiente: 'restrito', chave, sha256: createHash('sha256').update(xml).digest('hex'),
  });
});

it('recusa chave divergente, XML malformado, eventos parciais e erro da fonte', async () => {
  await expect(verificarEmProducaoRestrita(chave, fonte('autorizada', false))).resolves.toBeNull();
  await expect(verificarEmProducaoRestrita('8'.repeat(50), fonte('autorizada'))).resolves.toBeNull();
  await expect(verificarEmProducaoRestrita(chave, {
    ...fonte('autorizada'), nota: async () => ({ dados, xmlGzipBase64: 'QUJD' }),
  })).resolves.toBeNull();
  await expect(verificarEmProducaoRestrita(chave, {
    ...fonte('autorizada'), eventos: async () => { throw new Error('Indisponível'); },
  })).resolves.toBeNull();
});

it('a aplicação recusa a evidência restrita mesmo com hash, identidade e situação correspondentes', async () => {
  const medico = randomUUID();
  const resultado = await verificarEmProducaoRestrita(chave, fonte('autorizada'));
  expect(resultado).not.toBeNull();
  vi.stubEnv('AREA_MEDICA_AUTOMACOES_PILOTOS', medico);
  vi.stubEnv('AREA_MEDICA_VALIDACAO_FISCAL_URL', 'https://fiscal.example.test/consulta');
  vi.stubEnv('AREA_MEDICA_VALIDACAO_FISCAL_TOKEN', 'ficticio');
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(resultado)));
  expect(await validarNfseNacional(medico, xml, {
    emitente: dados.emitenteCnpj, tomador: dados.tomadorCnpj, razao: dados.tomadorRazaoSocial,
    total: 7000, pedidoEm: dados.emitidaEm,
  })).toMatchObject({ ok: false, motivo: expect.stringContaining('produção') });
});
