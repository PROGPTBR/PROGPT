// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { EditarCadastroCirurgia } from '@/components/medico/EditarCadastroCirurgia';
import { AreaMedicaRoot } from '@/components/medico/AreaMedicaRoot';
import { fluxosDaAutomacao } from '@/lib/medico/automacao-fluxos';
import { casarItens, totalDosItens } from '@/lib/medico/conciliacao';
import { dadosDeExemplo } from '@/lib/medico/exemplo';
import { AUTOMACAO_VAZIA, CONFIG_VAZIA, type Cirurgia, type Demonstrativo, type EstadoMedico, type Hospital, type Integracoes } from '@/lib/medico/types';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/components/assistants/CompradorImportDialog', () => ({ CompradorImportDialog: () => null }));
vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ estado: 'close', grupos: [], configurado: true }), { status: 200 })));

const HOJE = '2026-11-24';
afterEach(cleanup);
afterEach(() => window.history.replaceState(null, '', '/'));
const INTEGRACOES: Integracoes = { whatsapp: true, email_envio: true, email_entrada: 'medico-abc@inbound.exemplo.com', super_admin: false, btg: true };

/** O mesmo estado que "Carregar exemplo" grava, montado em memória. */
function estadoDeExemplo(): EstadoMedico {
  const ex = dadosDeExemplo(HOJE);
  const hospitais: Hospital[] = ex.hospitais.map((h) => ({ id: h.chave, nome: h.nome, email: h.email, prazo_pagamento_dias: h.prazo, exemplo: true }));
  let cirurgias: Cirurgia[] = ex.cirurgias.map((c, i) => ({
    id: `c${i}`, hospital_id: c.hospital, data: c.data, competencia: c.competencia, paciente: c.paciente, procedimento: c.procedimento, convenio: c.convenio, valor: c.valor,
    origem: 'whatsapp', demonstrativo_id: null, cobrada_em: c.cobrancas.at(-1) ?? null, funcao: c.funcao, registro: '', hora: '', cobrancas: c.cobrancas, observacao: '', exemplo: true,
  }));
  const demonstrativos: Demonstrativo[] = ex.demonstrativos.map((d, i) => {
    const itens = casarItens(d.itens, cirurgias, d.hospital, HOJE);
    const ids = new Set(itens.map((x) => x.cirurgia_id));
    cirurgias = cirurgias.map((c) => (ids.has(c.id) ? { ...c, demonstrativo_id: `d${i}` } : c));
    return { id: `d${i}`, hospital_id: d.hospital, referencia: d.referencia, cobertura_integral: d.cobertura_integral, recebido_em: d.recebido_em, valor_total: totalDosItens(d.itens), itens,
      nota_pedida_em: d.nota_pedida_em, nota_numero: d.nota_numero, nota_emitida_em: d.nota_emitida_em, nota_enviada_em: d.nota_enviada_em, pago_em: d.pago_em, valor_pago: d.valor_pago, exemplo: true, tipo: 'hospital' as const, pagador_nome: '', pagador_documento: '', pagador_contato: '' };
  });
  return { config: { ...CONFIG_VAZIA, ...ex.config }, hospitais, cirurgias, demonstrativos, entradas: [], conta: null, movimentos: [], documentos: [], indicacoes: [], integracoes: INTEGRACOES, automacao: { ...AUTOMACAO_VAZIA, status: 'ativa', agendador_disponivel: true, proxima_execucao_em: '2026-11-24T22:00:00Z' } };
}

describe('Área Médica (tela)', () => {
  it('envia somente os campos alterados após proteger a identificação vinculada', async () => {
    const estado = estadoDeExemplo();
    const cirurgia = estado.cirurgias.find((c) => c.demonstrativo_id)!;
    const enviar = vi.fn().mockResolvedValue(true);
    const fechar = vi.fn();
    render(<EditarCadastroCirurgia estado={estado} origem="Demonstrativo hospitalar" cirurgia={cirurgia} enviar={enviar} onFechar={fechar} />);
    expect(screen.getByText('Editar cirurgia')).toBeTruthy();
    expect((screen.getByLabelText('Nome do paciente') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText('Competência') as HTMLInputElement).value).toMatch(/^\d{2}\/\d{4}$/);
    fireEvent.change(screen.getByLabelText('Honorário previsto'), { target: { value: '0,00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar alterações' }));
    await waitFor(() => expect(fechar).toHaveBeenCalledOnce());
    expect(enviar).toHaveBeenCalledWith('PATCH', `/cirurgias/${cirurgia.id}`,
      { acao: 'editar_cadastro', valor: 0, revisao_cadastro: 0 }, 'Alterações salvas.');
  });

  it('oferece exclusão depois de desfazer uma realização sem vínculos registrada na versão anterior', async () => {
    const base = estadoDeExemplo();
    const c: Cirurgia = { ...base.cirurgias[0]!, id: 'ficticia', paciente: 'Procedimento Fictício', data: HOJE,
      origem: 'manual', confirmar: false, confirmada_na_agenda: true, demonstrativo_id: null,
      cobrada_em: null, cobrancas: [], revisao_agenda: 1 };
    base.cirurgias = [c];
    const fetchAnterior = globalThis.fetch;
    const consulta = vi.fn(async (_url: string, init?: RequestInit) => init?.method === 'PATCH'
      ? Response.json({ ok: true })
      : Response.json({ ...base, cirurgias: [{ ...c, confirmar: true, confirmada_na_agenda: false, revisao_agenda: 2 }] }));
    vi.stubGlobal('fetch', consulta);
    try {
      render(<AreaMedicaRoot estadoInicial={base} hoje={HOJE} abaInicial="agenda" />);
      expect(screen.queryByRole('button', { name: 'Excluir cirurgia de Procedimento Fictício' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Desfazer confirmação de Procedimento Fictício' }));
      fireEvent.click(within(screen.getByRole('dialog', { name: 'Desfazer confirmação' })).getByRole('button', { name: 'Desfazer confirmação' }));
      const lista = await screen.findByRole('region', { name: 'Próximas cirurgias' });
      fireEvent.click(within(lista).getByRole('button', { name: 'Excluir cirurgia de Procedimento Fictício' }));
      expect(screen.getByRole('dialog', { name: 'Excluir cirurgia' })).toBeTruthy();
    } finally {
      vi.stubGlobal('fetch', fetchAnterior);
    }
  });

  it('reativa pelo modal e atualiza a Agenda com o estado retornado do servidor', async () => {
    const base = estadoDeExemplo();
    const c: Cirurgia = { ...base.cirurgias[0]!, id: 'agenda-1', paciente: 'Paciente Reativação', data: HOJE,
      origem: 'manual', confirmar: true, cancelada_em: '2026-11-24T10:00:00Z', demonstrativo_id: null,
      cobrada_em: null, cobrancas: [], revisao_agenda: 1 };
    base.cirurgias = [c];
    const fetchAnterior = globalThis.fetch;
    const consulta = vi.fn(async (_url: string, init?: RequestInit) => init?.method === 'PATCH'
      ? Response.json({ ok: true })
      : Response.json({ ...base, cirurgias: [{ ...c, cancelada_em: null, revisao_agenda: 2 }] }));
    vi.stubGlobal('fetch', consulta);
    try {
      render(<AreaMedicaRoot estadoInicial={base} hoje={HOJE} abaInicial="agenda" />);
      fireEvent.click(screen.getByRole('button', { name: 'Reativar cirurgia de Paciente Reativação' }));
      fireEvent.click(within(screen.getByRole('dialog', { name: 'Reativar cirurgia' })).getByRole('button', { name: 'Reativar cirurgia' }));
      expect(await screen.findByRole('region', { name: 'Próximas cirurgias' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Reativar cirurgia de Paciente Reativação' })).toBeNull();
      expect(consulta).toHaveBeenCalledWith('/api/medico/cirurgias/agenda-1', expect.objectContaining({
        method: 'PATCH', body: JSON.stringify({ acao: 'reativar', revisao_agenda: 1 }),
      }));
      expect(consulta).toHaveBeenCalledWith('/api/medico', expect.objectContaining({ method: 'GET', cache: 'no-store' }));
    } finally {
      vi.stubGlobal('fetch', fetchAnterior);
    }
  });

  it('lista os próximos agendamentos sem depender do dia selecionado e sem prometer WhatsApp desativado', () => {
    const base = estadoDeExemplo();
    const c = base.cirurgias[0]!;
    base.integracoes = { ...base.integracoes, whatsapp: false };
    base.cirurgias = [
      { ...c, id: '1', origem: 'manual', data: '2026-12-01', hora: '16:00', paciente: 'Paciente Dois', confirmar: true, demonstrativo_id: null, cobrada_em: null, cobrancas: [] },
      { ...c, id: '2', origem: 'manual', data: '2026-11-26', hora: '09:00', paciente: 'Paciente Um', confirmar: true, demonstrativo_id: null, cobrada_em: null, cobrancas: [] },
      { ...c, id: '3', origem: 'manual', data: '2026-12-02', hora: '09:00', paciente: 'Paciente Cancelado', confirmar: true, cancelada_em: '2026-11-24T10:00:00Z' },
    ];
    render(<AreaMedicaRoot estadoInicial={base} hoje={HOJE} abaInicial="agenda" />);
    const tabela = within(screen.getByRole('region', { name: 'Próximas cirurgias' }));
    expect(tabela.getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[2]?.textContent))
      .toEqual(['Paciente Um', 'Paciente Dois']);
    fireEvent.click(tabela.getByRole('button', { name: 'Editar cirurgia de Paciente Dois' }));
    expect((within(screen.getByRole('dialog', { name: 'Editar cirurgia' })).getByLabelText('Hora') as HTMLInputElement).value).toBe('16:00');
    expect(screen.getByText(/Lembretes automáticos da agenda pelo WhatsApp estão indisponíveis/)).toBeTruthy();
  });

  it('conta nova começa pedindo os hospitais, com a opção de ver o exemplo', () => {
    render(<AreaMedicaRoot estadoInicial={{ config: CONFIG_VAZIA, hospitais: [], cirurgias: [], demonstrativos: [], entradas: [], conta: null, movimentos: [], documentos: [], indicacoes: [], integracoes: INTEGRACOES, automacao: AUTOMACAO_VAZIA }} hoje={HOJE} />);
    expect(screen.getByText('Comece pelos hospitais onde você opera')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Cadastrar hospital/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Ver com exemplo/ })).toBeTruthy();
  });

  it('visão geral mostra os indicadores e a fila do que fazer', () => {
    render(<AreaMedicaRoot estadoInicial={estadoDeExemplo()} hoje={HOJE} abaInicial="visao" />);
    expect(screen.getByText('A receber')).toBeTruthy();
    expect(screen.getByRole('list', { name: 'O que fazer agora' })).toBeTruthy();
    expect(screen.getByText(/2 cirurgias sem pagamento, cobrar de novo/)).toBeTruthy();
    expect(screen.getByText(/Hospital Itaipu: pedir a nota/)).toBeTruthy();
    expect(screen.getByText(/Dados de exemplo/)).toBeTruthy();
  });

  it('agrupa os indicadores antes dos atalhos e dos primeiros passos, mantendo suas ações', () => {
    const estado = estadoDeExemplo();
    estado.hospitais = estado.hospitais.map((hospital) => ({ ...hospital, exemplo: false }));
    estado.config.inicio_status = 'pulado';
    render(<AreaMedicaRoot estadoInicial={estado} hoje={HOJE} abaInicial="visao" />);

    const saldo = screen.getByText('A receber').closest('section')!;
    const indicadores = screen.getByText('Recebido neste mês').closest('ul')!;
    const mensal = screen.getByRole('heading', { name: /^Por mês/ }).closest('section')!;
    const atalhos = screen.getByRole('button', { name: 'Importar cirurgias' }).closest('ul')!;
    const passos = screen.getByRole('heading', { name: 'Primeiros passos' }).closest('section')!;

    expect(saldo.nextElementSibling).toBe(indicadores);
    expect(indicadores.nextElementSibling).toBe(mensal);
    expect(mensal.compareDocumentPosition(atalhos) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(atalhos.nextElementSibling).toBe(passos);
    expect(Array.from(indicadores.children).map((item) => item.querySelector('span')?.textContent))
      .toEqual(['Recebido neste mês ', 'Cirurgias sem pagamento ', 'Pago a menos ']);
    for (const rotulo of ['Recebido neste mês', 'Cirurgias sem pagamento', 'Pago a menos']) {
      expect(screen.getAllByText(rotulo)).toHaveLength(1);
    }
    expect(within(passos).getByRole('list').children).toHaveLength(7);
    expect(within(passos).getByRole('link', { name: /Ver o guia/ }).getAttribute('href')).toBe('/area-medica/guia');

    const semPagamento = within(indicadores).getByRole('button', { name: /^Cirurgias sem pagamento/ });
    fireEvent.click(within(semPagamento).getByRole('button', { name: 'Saiba mais' }));
    expect(screen.getByRole('tooltip').textContent).toContain('Cirurgias que já deveriam ter sido pagas');
    expect(within(semPagamento).getByRole('button', { name: '2' })).toBeTruthy();

    const mes = within(mensal).getAllByRole('button', { expanded: false }).find((botao) => botao.textContent?.includes('cirurgia'))!;
    fireEvent.click(mes);
    expect(mes.getAttribute('aria-expanded')).toBe('true');
    expect(within(mensal).getByRole('button', { name: 'Abrir em Cirurgias' })).toBeTruthy();

    fireEvent.keyDown(semPagamento, { key: 'Enter' });
    expect(new URL(window.location.href).searchParams.get('aba')).toBe('pendencias');
  });

  it('oculta os primeiros passos quando estão completos e os exibe se uma etapa voltar a ficar pendente', async () => {
    const estado = estadoDeExemplo();
    estado.hospitais = estado.hospitais.map((hospital) => ({ ...hospital, exemplo: false }));
    estado.cirurgias = estado.cirurgias.map((cirurgia) => ({ ...cirurgia, exemplo: false }));
    estado.demonstrativos = estado.demonstrativos.map((demonstrativo) => ({ ...demonstrativo, exemplo: false }));
    estado.config = { ...estado.config, inicio_status: 'respondido', medico_email: 'medico@example.test', whatsapp_numero: '5511999999999' };
    const fetchAnterior = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ...estado.automacao, status: 'pausada' })));

    try {
      render(<AreaMedicaRoot estadoInicial={estado} hoje={HOJE} abaInicial="visao" />);
      expect(screen.queryByRole('heading', { name: 'Primeiros passos' })).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: 'Pausar' }));
      const passos = (await screen.findByRole('heading', { name: 'Primeiros passos' })).closest('section')!;
      expect(within(passos).getByText('5 de 6')).toBeTruthy();
      expect((within(passos).getByRole('button', { name: /Ative sua automação/ }) as HTMLButtonElement).disabled).toBe(false);
    } finally {
      vi.stubGlobal('fetch', fetchAnterior);
    }
  });

  it('percorre as abas: cirurgias, demonstrativos (com o e-mail ao contador) e pendências (com a cobrança)', () => {
    render(<AreaMedicaRoot estadoInicial={estadoDeExemplo()} hoje={HOJE} abaInicial="visao" />);
    const abas = screen.getByRole('navigation', { name: 'Seções da Área Médica' });

    fireEvent.click(within(abas).getByText('Cirurgias'));
    expect(screen.getAllByText('Pagamento parcial').length).toBeGreaterThan(0);
    // 2 cirurgias atrasadas: aparecem na lista do celular e na tabela do computador, mais a opção do filtro.
    expect(screen.getAllByText('Demonstrativo solicitado').length).toBeGreaterThanOrEqual(2);

    fireEvent.click(within(abas).getByText('Demonstrativos e notas'));
    expect(screen.getByText(/Parcialmente pago/)).toBeTruthy();
    expect(screen.getByText(/saldo.*320,00/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Pedir a nota ao contador' }));
    const pedido = screen.getByRole('dialog', { name: 'Pedir a nota ao contador' });
    expect(within(pedido).getByText('paula@contabilidade-exemplo.com.br')).toBeTruthy();
    expect((within(pedido).getByLabelText('Texto do e-mail') as HTMLTextAreaElement).value).toContain('Hospital Itaipu');
    fireEvent.click(within(pedido).getByRole('button', { name: 'Fechar' }));

    fireEvent.click(within(abas).getByText(/Pendências a cobrar/));
    const cobrar = screen.getAllByRole('button', { name: /Enviar ao hospital/ });
    // Só o hospital que mandou o demonstrativo do mês sem duas cirurgias tem o que cobrar.
    expect(cobrar.length).toBe(1);
    expect(screen.getAllByRole('link', { name: /Baixar planilha/ }).length).toBe(1);
    expect(screen.getByText(/5 cirurgias estão dentro do ciclo normal/)).toBeTruthy();
    // As duas que o hospital deixou de fora já foram cobradas há 32 dias, sem resposta.
    expect(screen.getAllByText(/Cobrada 1 vez, sem resposta há 32 dias/).length).toBe(2);
    expect(screen.getByText('2 para cobrar')).toBeTruthy();
    fireEvent.click(cobrar[0]!);
    const texto = (screen.getByLabelText('Texto do e-mail') as HTMLTextAreaElement).value;
    expect(texto).toContain('planilha de levantamento de pendências');
    expect(texto).toContain('Todas já foram enviadas antes');
  });

  it('caixa de entrada: mensagens do grupo e e-mail recebido aparecem para conferir', () => {
    const estado = estadoDeExemplo();
    estado.config.grupo_nome = 'Cirurgias Dr. Eduardo';
    estado.entradas = [
      { id: 'e1', canal: 'whatsapp', remetente: 'Secretária', assunto: '', texto: 'feita hoje hérnia do J.P.', recebido_em: '2026-11-24T12:00:00Z' },
      { id: 'e2', canal: 'whatsapp', remetente: 'Você', assunto: '', texto: 'ok', recebido_em: '2026-11-24T12:05:00Z' },
      { id: 'e3', canal: 'email', remetente: 'repasse@hospital.com', assunto: 'Demonstrativo de novembro', texto: 'linhas...', recebido_em: '2026-11-24T13:00:00Z' },
    ];
    render(<AreaMedicaRoot estadoInicial={estado} hoje={HOJE} abaInicial="visao" />);
    const abas = screen.getByRole('navigation', { name: 'Seções da Área Médica' });

    fireEvent.click(within(abas).getByText('Cirurgias'));
    expect(screen.getByText(/2 mensagens novas/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ler cirurgias' }));
    expect((screen.getByLabelText('Texto com as cirurgias') as HTMLTextAreaElement).value).toContain('Secretária: feita hoje hérnia do J.P.');
    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }));

    fireEvent.click(within(abas).getByText('Demonstrativos e notas'));
    expect(screen.getByText('Demonstrativo de novembro')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Conferir demonstrativo' }));
    expect((screen.getByLabelText('Texto do demonstrativo') as HTMLTextAreaElement).value).toContain('linhas...');
  });

  it('bloqueia o salvamento de uma leitura incompleta e mantém o original disponível', () => {
    const estado = estadoDeExemplo();
    const hospital = estado.hospitais[0]!;
    estado.entradas = [{
      id: 'e4', canal: 'email', remetente: 'teste@exemplo.test', assunto: 'Arquivo de teste',
      texto: 'Cinco cirurgias, total R$ 10.000,00', recebido_em: '2026-11-24T13:00:00Z',
      anexos_guardados: [{ id: 'original', nome: 'original.xlsx', tipo: 'autorizacao' }],
      leitura: {
        tipo: 'autorizacao', motivo: 'Linha sem dados suficientes.',
        linhas: [{
          hospital: hospital.nome, competencia: '11/2026', paciente: 'null', data: null, procedimento: '',
          registro: '', convenio: '', previsto: null, autorizado: null, pago: null,
        }],
      },
    }];
    render(<AreaMedicaRoot estadoInicial={estado} hoje={HOJE} abaInicial="demonstrativos" />);
    expect(screen.getByRole('link', { name: 'original.xlsx' }).getAttribute('href')).toBe('/api/medico/documentos/original');
    fireEvent.click(screen.getByRole('button', { name: 'Conferir demonstrativo' }));
    expect((screen.getByRole('button', { name: 'Salvar demonstrativo' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('status').textContent).toContain('Cada linha precisa');
  });

  it('cobrança direta, envio automático e integrações estão na tela', () => {
    render(<AreaMedicaRoot estadoInicial={estadoDeExemplo()} hoje={HOJE} abaInicial="visao" />);
    const abas = screen.getByRole('navigation', { name: 'Seções da Área Médica' });

    fireEvent.click(within(abas).getByText('Demonstrativos e notas'));
    fireEvent.click(screen.getByRole('button', { name: 'Pedir a nota ao contador' }));
    expect(screen.getByRole('button', { name: /Enviar agora/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }));
    fireEvent.click(screen.getByRole('button', { name: /Pagou na hora/ }));
    expect(screen.getByText('CPF ou CNPJ de quem paga')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }));

    fireEvent.click(within(abas).getByText('Integrações'));
    expect(screen.getByRole('heading', { name: /WhatsApp institucional/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Conectar WhatsApp' })).toBeNull();
    expect(screen.getByText('Conferência fiscal manual')).toBeTruthy();
    expect(screen.getByText('Disponível em Demonstrativos e notas')).toBeTruthy();
    expect(screen.getByText('Avisos fora da tela')).toBeTruthy();
    expect(screen.getByText('medico-abc@inbound.exemplo.com')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'WhatsApp' })).toBeNull();
  });

  it('automações: pendência vira instrução com botão para a tela certa e revalida ao voltar de Integrações', async () => {
    const base = estadoDeExemplo();
    const estado = {
      ...base,
      hospitais: base.hospitais.map((hospital) => ({ ...hospital, exemplo: false })),
      integracoes: { ...INTEGRACOES, whatsapp: false, email_entrada: 'medico-abc@inbound.exemplo.com', email_recebido: false },
    };
    const pendente = { ...estado.automacao, fluxos: fluxosDaAutomacao(estado) };
    const configurada = { ...pendente, fluxos: fluxosDaAutomacao({ ...estado, integracoes: { ...estado.integracoes, email_recebido: true } }) };
    const buscar = vi.mocked(fetch);
    // Integrações consulta o código do Gmail; Automações revalida o painel.
    let consultasDoPainel = 0;
    buscar.mockImplementation(async (url) => {
      if (String(url).includes('/email/confirmacao')) return Response.json({ codigo: null, link: null, recebido_em: null });
      consultasDoPainel += 1;
      return Response.json(consultasDoPainel === 1 ? pendente : configurada);
    });

    render(<AreaMedicaRoot estadoInicial={{ ...estado, automacao: pendente }} hoje={HOJE} abaInicial="automacoes" />);
    const card = (nome: string) => within(screen.getByRole('heading', { name: nome }).closest('li')!);
    await waitFor(() => expect(consultasDoPainel).toBe(1));
    for (const nome of ['E-mails dos hospitais', 'Anexos e demonstrativos']) {
      expect(card(nome).getByText('Falta um passo')).toBeTruthy();
      expect(card(nome).getByText(/Encaminhe os e-mails dos hospitais/)).toBeTruthy();
      expect(card(nome).getByRole('button', { name: /Abrir Integrações/ })).toBeTruthy();
    }
    expect(card('Pagamentos pendentes').queryByRole('button')).toBeNull();
    // Nenhum texto técnico de erro na tela.
    expect(screen.queryByText(/violates|null value|\[medico/)).toBeNull();

    fireEvent.click(card('E-mails dos hospitais').getByRole('button', { name: /Abrir Integrações/ }));
    expect(new URLSearchParams(window.location.search).get('aba')).toBe('integracoes');
    expect(screen.getByRole('heading', { name: /Recebimento automático/ }).id).toBe('recebimento-de-email');
    expect(screen.getByRole('heading', { name: 'Encaminhamento de e-mails dos hospitais' }).id).toBe('encaminhamento-de-email');
    expect(screen.getByText('Faça um teste')).toBeTruthy();

    const menu = within(screen.getByRole('navigation', { name: 'Menu da Área Médica' }));
    fireEvent.click(menu.getByRole('button', { name: 'Automações' }));
    expect(new URLSearchParams(window.location.search).get('aba')).toBe('automacoes');
    await waitFor(() => expect(card('E-mails dos hospitais').getByText('Funcionando')).toBeTruthy());
    expect(buscar).toHaveBeenLastCalledWith('/api/medico/automacoes', expect.objectContaining({ method: 'GET' }));
    expect(card('Anexos e demonstrativos').getByText('Funcionando')).toBeTruthy();
  });

  it('abre Configurações pelo menu e mantém os demais parâmetros da URL', async () => {
    window.history.replaceState(null, '', '/area-medica?aba=visao&origem=painel#antigo');
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ procedimentos: 7 }));
    render(<AreaMedicaRoot estadoInicial={estadoDeExemplo()} hoje={HOJE} abaInicial="visao" />);

    const menu = within(screen.getByRole('navigation', { name: 'Menu da Área Médica' }));
    fireEvent.click(menu.getByRole('button', { name: 'Configurações' }));
    expect(screen.getByRole('heading', { name: 'Gerenciamento de dados' })).toBeTruthy();
    expect(await screen.findByText('7')).toBeTruthy();
    expect(window.location.pathname + window.location.search).toBe('/area-medica?aba=configuracoes&origem=painel');
    expect(window.location.hash).toBe('');
  });

  it('limpa o retorno do BTG mantendo a aba Banco e o caminho atual', () => {
    window.history.replaceState(null, '', '/area-medica?aba=banco&banco=conectado&motivo=teste&origem=painel');
    render(<AreaMedicaRoot estadoInicial={estadoDeExemplo()} hoje={HOJE} abaInicial="banco" aviso={{ ok: true, texto: 'Conta conectada.' }} />);
    expect(window.location.pathname + window.location.search).toBe('/area-medica?aba=banco&origem=painel');
  });

  it('banco: liga a conta do BTG, mostra o que entrou e saiu e sugere o pagamento com imposto retido', () => {
    const estado = estadoDeExemplo();
    render(<AreaMedicaRoot estadoInicial={estado} hoje={HOJE} abaInicial="banco" />);
    expect(screen.getByRole('button', { name: 'Conectar BTG' })).toBeTruthy();
    expect(screen.getAllByText(/Conferir extrato/).length).toBeGreaterThan(0);
    cleanup();

    const enviada = estado.demonstrativos.find((d) => d.nota_enviada_em && !d.pago_em)!;
    estado.conta = { cnpj: '11222333000181', conectado_em: '2026-11-01T12:00:00Z', erro: '' };
    estado.movimentos = [
      { id: 'm1', data: '2026-11-23T15:00:00Z', sentido: 'entrada', valor: enviada.valor_total - 500, forma: 'TED', descricao: "TED RECEBIDA NITEROI D'OR", contraparte: '', demonstrativo_id: null },
      { id: 'm2', data: '2026-11-20T15:00:00Z', sentido: 'saida', valor: 1200, forma: 'Pix', descricao: 'Pix enviado', contraparte: 'CONTABILIDADE', demonstrativo_id: null },
    ];
    render(<AreaMedicaRoot estadoInicial={estado} hoje={HOJE} abaInicial="banco" />);
    expect(screen.getByText(/11\.222\.333\/0001-81/)).toBeTruthy();
    expect(screen.getByText('Entrou neste mês')).toBeTruthy();
    expect(screen.getByText('Saiu neste mês')).toBeTruthy();
    expect(screen.getByText(/Provável/)).toBeTruthy();
    expect(screen.getByText(/a menos que a nota/)).toBeTruthy();
  });

  it('abre pelo cockpit: destaque grande, fileiras e entrada direto no lugar certo', () => {
    render(<AreaMedicaRoot estadoInicial={estadoDeExemplo()} hoje={HOJE} />);
    // O primeiro destaque é o que há a receber, em número grande.
    expect(screen.getByRole('heading', { level: 1, name: /21\.520,00/ })).toBeTruthy();
    for (const fileira of ['Mural dos hospitais', 'Para cobrar', 'Notas em andamento', 'Meses']) expect(screen.getByRole('heading', { name: fileira })).toBeTruthy();
    // Passa para o destaque das cirurgias que ficaram de fora e entra por ele.
    fireEvent.click(screen.getByRole('button', { name: 'Sem pagamento' }));
    expect(screen.getByRole('heading', { level: 1, name: '2 cirurgias' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Cobrar agora/ }));
    // Saiu do cockpit e caiu na aba de pendências.
    expect(screen.queryByRole('heading', { name: 'Mural dos hospitais' })).toBeNull();
    expect(screen.getByText('2 para cobrar')).toBeTruthy();
  });
});
