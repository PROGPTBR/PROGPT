// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Cadastros } from '@/components/medico/Cadastros';
import { AUTOMACAO_VAZIA, CONFIG_VAZIA, type EstadoMedico } from '@/lib/medico/types';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('distingue cadastro inválido, ausente e prazo sem comprovação e abre o campo do hospital certo', () => {
  const enviar = vi.fn();
  const estado: EstadoMedico = {
    config: CONFIG_VAZIA, demonstrativos: [],
    cirurgias: [], entradas: [], conta: null, movimentos: [], documentos: [], indicacoes: [],
    hospitais: [
      { id: 'a', nome: 'Hospital A', email: '', cnpj: '00000000000000', prazo_pagamento_dias: 30, demonstrativo_dia: 10, demonstrativo_meses: 2, exemplo: false },
      { id: 'b', nome: 'Hospital B', email: 'hospital@example.test', prazo_pagamento_dias: 30, exemplo: false },
    ],
    integracoes: { email_entrada: null, email_envio: false, whatsapp: false, super_admin: false, btg: false },
    automacao: AUTOMACAO_VAZIA,
  };
  render(<Cadastros estado={estado} enviar={enviar} hoje="2026-12-13" recarregar={vi.fn()} />);
  const linha = screen.getByText('Hospital A').closest('li')!;
  fireEvent.click(within(linha).getByText('Checklist de configuração e automações'));
  expect(within(linha).getAllByText('Ausente').length).toBeGreaterThan(1);
  expect(within(linha).getByText('Inválido')).toBeVisible();
  expect(within(linha).getByText('Sem comprovação')).toBeVisible();
  const campo = within(linha).getByRole('button', { name: 'CNPJ do tomador' });
  fireEvent.click(campo);
  const input = within(linha).getByLabelText('CNPJ do hospital (opcional)');
  expect(input.closest('details')).toHaveAttribute('open');
  expect(input).toHaveFocus();
  expect(enviar).not.toHaveBeenCalled();
});
