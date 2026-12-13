import { afterEach, expect, it, vi } from 'vitest';
import { documentosAutomaticosHabilitados, validacaoFiscalAutomaticaHabilitada } from '@/lib/medico/controles-documentos';
import { resumoDoHospital, situacaoValidacaoFiscal } from '@/lib/medico/prontidao-hospital';
import { AUTOMACAO_VAZIA, CONFIG_VAZIA, type Hospital } from '@/lib/medico/types';
import { CNPJ_NUMERICO_SINTETICO } from '../../fixtures/medico/cnpj-sintetico';

afterEach(() => vi.unstubAllEnvs());

const h: Hospital = {
  id: 'a', nome: 'Hospital fictício', exemplo: false, email: 'demo@example.test', email_notas: 'notas@example.test',
  cnpj: CNPJ_NUMERICO_SINTETICO, razao_social: 'Hospital fictício', prazo_pagamento_dias: 30, pedido_nota_automatico: true,
};

it('aplica escopo e piloto documental e mantém as flags fiscais independentes', () => {
  vi.stubEnv('AREA_MEDICA_DOCUMENTOS_ESCOPO', 'demonstrativos');
  vi.stubEnv('AREA_MEDICA_DOCUMENTOS_AUTO', 'true');
  vi.stubEnv('AREA_MEDICA_DOCUMENTOS_PILOTOS', 'teste');
  vi.stubEnv('AREA_MEDICA_VALIDAR_NOTA_AUTO', 'true');
  vi.stubEnv('AREA_MEDICA_RECEBER_NOTA_CONTADOR', 'false');
  vi.stubEnv('AREA_MEDICA_ENCAMINHAMENTO_FISCAL_AUTO', 'true');
  expect(documentosAutomaticosHabilitados('outra-conta', true)).toBe(false);
  expect(documentosAutomaticosHabilitados('teste', false)).toBe(false);
  expect(documentosAutomaticosHabilitados('TESTE', true)).toBe(true);
  expect(validacaoFiscalAutomaticaHabilitada(true)).toBe(false);
  vi.stubEnv('AREA_MEDICA_ENCAMINHAMENTO_FISCAL_AUTO', 'false');
  vi.stubEnv('AREA_MEDICA_RECEBER_NOTA_CONTADOR', 'true');
  expect(validacaoFiscalAutomaticaHabilitada(true)).toBe(true);
  expect(validacaoFiscalAutomaticaHabilitada(false)).toBe(false);
});

it('distingue autorização local, flag efetiva, prontidão e histórico fiscal', () => {
  const estado: Parameters<typeof resumoDoHospital>[0] = {
    config: { ...CONFIG_VAZIA, contador_email: 'contador@example.test', empresa_cnpj: CNPJ_NUMERICO_SINTETICO, empresa_nome: 'Empresa fictícia' },
    hospitais: [h], demonstrativos: [],
    integracoes: {
      email_entrada: 'alias@example.test', email_estado: 'operacional', email_envio: true, validacao_fiscal: true,
      whatsapp: false, super_admin: false, btg: false,
      prontidao: { verificador: true, contador: true, documentos: true },
    },
    automacao: { ...AUTOMACAO_VAZIA, status: 'ativa', agendador_disponivel: true, financeiro: [
      { id: 'pedido_nota', nome: 'Pedido', habilitada: false, operacional: false, situacao: 'Desligada', ultimo_envio: null },
      { id: 'envio_nota', nome: 'Encaminhamento', habilitada: false, operacional: false, situacao: 'Desligada', ultimo_envio: null },
    ] },
  };
  const linhas = () => resumoDoHospital(estado, h).automacoes;
  expect(linhas().find((linha) => linha.nome === 'Receber e processar demonstrativos')?.motivos).toEqual([]);
  expect(linhas().find((linha) => linha.nome === 'Solicitar nota ao contador')?.motivos).toContain('Peça à 2BSUPPLY para liberar esta função.');
  expect(linhas().find((linha) => linha.nome === 'Validar nota fiscal')?.motivos).toEqual([]);
  expect(situacaoValidacaoFiscal(estado)).toContain('aguardando a primeira validação');
  estado.integracoes.prontidao!.verificador = false;
  expect(situacaoValidacaoFiscal(estado)).toContain('Falta configurar o verificador oficial');
  expect(linhas().find((linha) => linha.nome === 'Validar nota fiscal')?.motivos).toContain('Peça à 2BSUPPLY para configurar o verificador oficial.');
  expect(resumoDoHospital(estado, { ...h, exemplo: true }).automacoes.every((l) => l.motivos[0] === 'Este cadastro é de exemplo.')).toBe(true);
});
