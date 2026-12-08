import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PUT as salvarCadastro } from '@/app/api/medico/config/route';
import { PUT as salvarInicio } from '@/app/api/medico/inicio/route';
import { POST as cadastrarHospital } from '@/app/api/medico/[recurso]/route';
import { PATCH as editarHospital } from '@/app/api/medico/[recurso]/[id]/route';
import { medicoOuErro } from '@/lib/medico/acesso-servidor';
import { atualizarHospital, criarHospital, salvarConfig } from '@/lib/medico/service';
import { CNPJ_ALFANUMERICO_SINTETICO, CNPJ_ALFANUMERICO_SINTETICO_FORMATADO, CNPJ_INVALIDO_SINTETICO } from '../../fixtures/medico/cnpj-sintetico';

vi.mock('@/lib/medico/acesso-servidor', () => ({ medicoOuErro: vi.fn() }));
vi.mock('@/lib/medico/service', () => ({
  atualizarHospital: vi.fn(), criarHospital: vi.fn(), salvarConfig: vi.fn(), RECURSOS: ['hospitais'],
}));

const dono = 'medico-autorizado';
const id = '12345678-1111-4111-8111-123456789abc';
const nome = 'Hospital fictício';
const contexto = { params: { recurso: 'hospitais', id } };
const req = (method: string, corpo: object) => new Request('https://example.invalid/api/medico', {
  method, body: JSON.stringify(corpo),
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(medicoOuErro).mockResolvedValue({ id: dono });
  vi.mocked(salvarConfig).mockResolvedValue(true);
  vi.mocked(atualizarHospital).mockResolvedValue(true);
});

describe('validação de CNPJ nas rotas da Área Médica', () => {
  it.each([salvarCadastro, salvarInicio])('rejeita CNPJ de empresa inválido e preserva o valor quando o campo é omitido', async (salvar) => {
    const resposta = await salvar(req('PUT', { empresa_cnpj: CNPJ_INVALIDO_SINTETICO }));
    expect(resposta.status).toBe(400);
    expect(await resposta.json()).toMatchObject({ message: expect.stringContaining('CNPJ inválido') });
    expect(salvarConfig).not.toHaveBeenCalled();
    expect((await salvar(req('PUT', { empresa_nome: 'Empresa fictícia' }))).status).toBe(200);
    expect(salvarConfig).toHaveBeenCalledWith(dono, { empresa_nome: 'Empresa fictícia' });
  });

  it('rejeita CNPJ inválido ao criar ou editar hospitais e normaliza um CNPJ alfanumérico válido', async () => {
    const criar = await cadastrarHospital(req('POST', { nome, cnpj: CNPJ_INVALIDO_SINTETICO }), contexto);
    const editar = await editarHospital(req('PATCH', { cnpj: CNPJ_INVALIDO_SINTETICO }), contexto);
    for (const resposta of [criar, editar]) {
      expect(resposta.status).toBe(400);
      expect(await resposta.json()).toMatchObject({ message: expect.stringContaining('CNPJ inválido') });
    }
    expect(criarHospital).not.toHaveBeenCalled();
    expect(atualizarHospital).not.toHaveBeenCalled();
    expect((await editarHospital(req('PATCH', { cnpj: CNPJ_ALFANUMERICO_SINTETICO_FORMATADO }), contexto)).status).toBe(200);
    expect(atualizarHospital).toHaveBeenCalledWith(dono, id, { cnpj: CNPJ_ALFANUMERICO_SINTETICO });
  });
});
