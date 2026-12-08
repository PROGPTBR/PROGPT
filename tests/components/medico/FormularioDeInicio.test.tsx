// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FormularioDeInicio } from '@/components/medico/FormularioDeInicio';
import { ProcessarOriginais } from '@/components/medico/ProcessarOriginais';
import { AUTOMACAO_VAZIA, CONFIG_VAZIA, type Documento, type EstadoMedico, type Hospital } from '@/lib/medico/types';
import { CNPJ_INVALIDO_SINTETICO } from '../../fixtures/medico/cnpj-sintetico';

const hospital: Hospital = { id: 'hospital-1', nome: 'Hospital Itaipu', email: 'financeiro@example.invalid', prazo_pagamento_dias: 0, exemplo: false };
const estado: EstadoMedico = {
  config: CONFIG_VAZIA, hospitais: [], cirurgias: [], demonstrativos: [], entradas: [], conta: null, movimentos: [],
  documentos: [], indicacoes: [], integracoes: { email_envio: false, email_entrada: null, whatsapp: false, super_admin: false, btg: false },
  automacao: AUTOMACAO_VAZIA,
};
const resposta = (dados: object, status = 200) => new Response(JSON.stringify(dados), { status });
const chamada = () => fireEvent.click(screen.getByRole('button', { name: 'Continuar' }));
const continuar = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Continuar' });
const arquivo = (id: string, tipo: Documento['tipo'], nome: string): Documento =>
  ({ id, tipo, nome, demonstrativo_id: null, mime: '', tamanho: 100, created_at: '2026-12-01' });

beforeEach(() => vi.stubGlobal('scrollTo', vi.fn()));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function abrirHospitais(inicial = estado) {
  render(<FormularioDeInicio estadoInicial={inicial} />);
  chamada();
  await screen.findByRole('heading', { name: 'Empresa e contador' });
  chamada();
  await screen.findByRole('heading', { name: 'Hospitais' });
}

async function abrirDocumentos(documentos: Documento[]) {
  await abrirHospitais({ ...estado, hospitais: [hospital], documentos });
  chamada();
  await screen.findByRole('heading', { name: 'Banco' });
  chamada();
  await screen.findByRole('heading', { name: 'Documentos' });
}

function preencher() {
  fireEvent.change(screen.getByLabelText('Nome do hospital'), { target: { value: hospital.nome } });
  fireEvent.change(screen.getByRole('textbox', { name: /E-mail principal/ }), { target: { value: hospital.email } });
  fireEvent.change(screen.getByRole('textbox', { name: /Paga em/ }), { target: { value: '0' } });
}

describe('primeiro acesso', () => {
  it('sinaliza o CNPJ legado inválido e permite seguir sem sobrescrevê-lo', async () => {
    const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => resposta({}));
    vi.stubGlobal('fetch', fetcher);
    render(<FormularioDeInicio estadoInicial={{ ...estado, config: { ...CONFIG_VAZIA, empresa_cnpj: CNPJ_INVALIDO_SINTETICO } }} />);
    chamada();
    await screen.findByRole('heading', { name: 'Empresa e contador' });
    expect(screen.getByRole('textbox', { name: 'CNPJ da empresa (opcional)' }).getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText(/CNPJ inválido/)).toBeTruthy();
    expect(continuar().disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Regularizar CNPJ depois' }));
    await screen.findByRole('heading', { name: 'Hospitais' });
    const salvamentos = fetcher.mock.calls.filter(([url]) => url.endsWith('/inicio'));
    expect(salvamentos.length).toBeGreaterThan(0);
    for (const [, init] of salvamentos) expect(JSON.parse(String(init?.body))).not.toHaveProperty('empresa_cnpj');
  });

  it('guarda o rascunho ao voltar e salva o hospital antes de continuar', async () => {
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/hospitais')) {
        expect(JSON.parse(String(init?.body))).toMatchObject({ nome: hospital.nome, email: hospital.email, prazo_pagamento_dias: 0 });
        return resposta({ hospital });
      }
      return resposta({});
    });
    vi.stubGlobal('fetch', fetcher);
    await abrirHospitais();
    preencher();
    fireEvent.click(screen.getByRole('button', { name: 'Voltar' }));
    chamada();
    await screen.findByRole('heading', { name: 'Hospitais' });
    expect((screen.getByLabelText('Nome do hospital') as HTMLInputElement).value).toBe(hospital.nome);
    chamada();
    await screen.findByRole('heading', { name: 'Banco' });
    fireEvent.click(screen.getByRole('button', { name: 'Voltar' }));
    expect(screen.getByText(hospital.nome)).toBeTruthy();
    chamada();
    await screen.findByRole('heading', { name: 'Banco' });
    expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/hospitais'))).toHaveLength(1);
  });

  it('mantém dados e etapa ao receber uma rejeição do cadastro', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('/hospitais')
      ? resposta({ message: 'Hospital já cadastrado.' }, 400) : resposta({})));
    await abrirHospitais();
    preencher();
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar hospital' }));
    await screen.findByRole('alert');
    expect(screen.getByText('Hospital já cadastrado.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Hospitais' })).toBeTruthy();
    expect((screen.getByLabelText('Nome do hospital') as HTMLInputElement).value).toBe(hospital.nome);
  });

  it('reprocessa pelo ID do original e só prepara o demonstrativo automaticamente após confirmar as cirurgias', async () => {
    const planilha = arquivo('planilha', 'cirurgias', 'cirurgias.xlsx');
    const pdf = arquivo('pdf', 'demonstrativo', 'demonstrativo.pdf');
    let tentativas = 0;
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/importacoes/importacao')) return resposta({ ok: true });
      const { documentoId } = JSON.parse(String(init?.body));
      if (documentoId === pdf.id) return resposta({ estado: 'duplicado', mensagem: 'Já importado.' });
      if (++tentativas === 1) return resposta({ message: 'Tente reprocessar.' }, 500);
      return resposta({ estado: 'aguardando_conferencia',
        sugestoes: { tipo: 'cirurgias', hospital: hospital.nome, hospitalId: hospital.id, competencia: '2026-11' },
        previa: { id: 'importacao', documento: planilha, hospital: hospital.nome, hospital_id: hospital.id, competencia: '2026-11', quantidade: 1,
          valor_total: 2500, linhas: [{ situacao: 'novo', motivo: '', registro: '1', data: '2026-11-03', previsto: 2500 }] },
      });
    });
    vi.stubGlobal('fetch', fetcher);
    const recarregar = vi.fn(async () => {});
    render(<ProcessarOriginais documentos={[pdf, planilha]} hospitais={[hospital]} importacoes={[]} recarregar={recarregar} automatico />);
    await screen.findByText('Falha no processamento');
    expect(fetcher).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Reprocessar original' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirmar importação' }));
    await screen.findByText('Duplicado');
    expect(screen.getByText('Importado')).toBeTruthy();
    await waitFor(() => expect(recarregar).toHaveBeenCalledOnce());
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      '/api/medico/importacoes/original', '/api/medico/importacoes/original',
      '/api/medico/importacoes/importacao', '/api/medico/importacoes/original',
    ]);
  });
});

describe('controle de documentos do primeiro acesso', () => {
  const planilha = arquivo('planilha', 'cirurgias', 'cirurgias.xlsx');
  const pdf = arquivo('pdf', 'demonstrativo', 'demonstrativo.pdf');

  it('bloqueia durante leitura e conferência e libera após a última confirmação', async () => {
    let pendentes = [planilha.id, pdf.id];
    const emLeitura = Promise.withResolvers<Response>();
    const montarPrevia = (doc: Documento) => resposta({ estado: 'aguardando_conferencia',
      sugestoes: { tipo: doc.tipo, hospital: hospital.nome, hospitalId: hospital.id, competencia: '2026-11' },
      previa: { id: doc.id, documento: doc, hospital: hospital.nome, hospital_id: hospital.id,
        competencia: '2026-11', quantidade: 1, valor_total: 2500,
        linhas: [{ situacao: 'novo', motivo: '', registro: '1', data: '2026-11-03', previsto: 2500 }] },
    });
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/inicio') && init?.method !== 'PUT') return resposta({ total: 2, pendentes });
      if (url === '/api/medico') return resposta({ ...estado, hospitais: [hospital], documentos: [planilha, pdf] });
      if (url.endsWith('/importacoes/original')) {
        return JSON.parse(String(init?.body)).documentoId === planilha.id ? emLeitura.promise : montarPrevia(pdf);
      }
      if (/\/importacoes\/(planilha|pdf)$/.test(url)) {
        pendentes = pendentes.filter((id) => !url.endsWith(id));
      }
      return resposta({});
    });
    vi.stubGlobal('fetch', fetcher);
    await abrirDocumentos([planilha, pdf]);
    await screen.findByText(/Há 2 documentos pendentes/);
    await screen.findByText('Processando');
    expect(continuar().disabled).toBe(true);
    expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/importacoes/original'))).toHaveLength(1);
    emLeitura.resolve(montarPrevia(planilha));
    const confirmarPrimeiro = await screen.findByRole('button', { name: 'Confirmar importação' });
    expect(continuar().disabled).toBe(true);
    fireEvent.click(confirmarPrimeiro);
    await screen.findByText(/Há 1 documento pendente/);
    expect(continuar().disabled).toBe(true);
    fireEvent.click(await screen.findByRole('button', { name: 'Confirmar importação' }));
    await screen.findByText('Todos os documentos que exigem importação foram conferidos.');
    expect(continuar().disabled).toBe(false);
    chamada();
    await screen.findByRole('heading', { name: 'Quem opera' });
    expect(fetcher.mock.calls.some(([url, init]) => url.endsWith('/inicio') && init?.body === '{"acao":"avancar_documentos"}')).toBe(true);
  });

  it('só adia após confirmar o aviso e preserva o original em caso de falha', async () => {
    const confirmar = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    vi.stubGlobal('confirm', confirmar);
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/inicio') && init?.method !== 'PUT') return resposta({ total: 1, pendentes: [planilha.id] });
      if (url.endsWith('/importacoes/original')) return resposta({ message: 'Falha de leitura.' }, 409);
      return resposta({});
    });
    vi.stubGlobal('fetch', fetcher);
    await abrirDocumentos([planilha]);
    await screen.findByText('Falha no processamento');
    expect(screen.getByRole('link', { name: planilha.nome }).getAttribute('href')).toContain(planilha.id);
    expect(continuar().disabled).toBe(true);
    const depois = screen.getByRole('button', { name: 'Concluir documentos depois' });
    fireEvent.click(depois);
    expect(fetcher.mock.calls.some(([url, init]) => url.endsWith('/inicio') && init?.method === 'POST')).toBe(false);
    fireEvent.click(depois);
    await screen.findByRole('heading', { name: 'Quem opera' });
    expect(confirmar).toHaveBeenCalledWith(expect.stringContaining('não alimentarão os indicadores financeiros'));
    expect(fetcher.mock.calls.some(([, init]) => init?.body === '{"acao":"avancar_documentos","confirmarDocumentosDepois":true}')).toBe(true);
  });

  it.each([[], [arquivo('modelo', 'modelo_pendencias', 'modelo.xlsx')]])(
    'avisa e permite avançar sem arquivos de importação',
    async (...itens) => {
      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) =>
        resposta(url.endsWith('/inicio') && init?.method !== 'PUT' ? { total: 0, pendentes: [] } : {})));
      await abrirDocumentos(itens);
      await screen.findByText(/Nenhuma planilha de cirurgias ou demonstrativo foi anexado/);
      expect(continuar().disabled).toBe(false);
      chamada();
      await screen.findByRole('heading', { name: 'Quem opera' });
    },
  );
});
