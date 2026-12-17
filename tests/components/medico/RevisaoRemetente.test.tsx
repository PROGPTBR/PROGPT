// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Demonstrativos } from '@/components/medico/Demonstrativos';
import { REMETENTE_SEM_AUTORIZACAO } from '@/lib/medico/revisao-remetente';
import { AUTOMACAO_VAZIA, CONFIG_VAZIA, type Entrada, type EstadoMedico } from '@/lib/medico/types';

afterEach(cleanup);

it('separa a autorização explícita de uma entrada arquivada do pedido de reprocessamento', async () => {
  const remetente = 'documentos@hospital.example.test';
  const entrada: Entrada = {
    id: 'entrada', canal: 'email', remetente, remetente_verificado: remetente, autenticacao_consultada: true,
    assunto: 'Demonstrativo fictício', texto: '', recebido_em: '2026-12-09', tratado_em: '2026-12-10',
    anexos_guardados: [{ id: 'documento', nome: 'original.pdf', tipo: 'autorizacao' }],
    leitura: { tipo: 'autorizacao', motivo: REMETENTE_SEM_AUTORIZACAO, linhas: [{ hospital: 'HOSPITAL FICTÍCIO',
      competencia: '2026-11', paciente: 'Paciente fictício', data: '2026-11-23', procedimento: 'Procedimento fictício',
      registro: 'F-01', convenio: '', previsto: null, autorizado: 700, pago: null }] },
  };
  const hospital = { id: 'hospital', nome: 'Hospital Fictício', email: '', prazo_pagamento_dias: 30, exemplo: false };
  const estado: EstadoMedico = {
    config: CONFIG_VAZIA, hospitais: [hospital], cirurgias: [], demonstrativos: [], entradas: [], revisoes_remetentes: [entrada],
    conta: null, movimentos: [], documentos: [], indicacoes: [], automacao: AUTOMACAO_VAZIA,
    integracoes: { email_entrada: null, email_envio: false, whatsapp: false, super_admin: false, btg: false },
  };
  const enviar = vi.fn(async () => null);
  const recarregar = vi.fn(async () => {});
  const tela = render(<Demonstrativos estado={estado} enviar={enviar} recarregar={recarregar} hoje="2026-12-17" />);
  expect(screen.getByRole('link', { name: 'original.pdf' })).toHaveAttribute('href', '/api/medico/documentos/documento');
  expect(screen.queryByRole('button', { name: 'Reprocessar demonstrativo' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Conferir e autorizar remetente' }));
  const modal = screen.getByRole('dialog', { name: 'Autorizar remetente de demonstrativos' });
  const confirmar = within(modal).getByRole('button', { name: 'Autorizar somente para este hospital' });
  expect(confirmar).toBeDisabled();
  fireEvent.click(within(modal).getByRole('checkbox'));
  expect(confirmar).toBeEnabled();
  fireEvent.click(confirmar);
  await waitFor(() => expect(confirmar).toBeEnabled());
  expect(enviar).toHaveBeenCalledTimes(1);
  expect(enviar).toHaveBeenCalledWith('PATCH', '/entradas', {
    id: 'entrada', hospital_id: 'hospital', remetente, confirmado: true, acao: 'autorizar',
  }, expect.any(String));
  fireEvent.click(within(modal).getByRole('button', { name: 'Fechar' }));

  tela.rerender(<Demonstrativos estado={{ ...estado, hospitais: [{ ...hospital, emails_demonstrativos: [remetente] }] }}
    enviar={enviar} recarregar={recarregar} hoje="2026-12-17" />);
  fireEvent.click(screen.getByRole('button', { name: 'Reprocessar demonstrativo' }));
  await waitFor(() => expect(enviar).toHaveBeenLastCalledWith('PATCH', '/entradas', {
    id: 'entrada', hospital_id: 'hospital', remetente, confirmado: true, acao: 'reprocessar',
  }, expect.any(String)));
});
