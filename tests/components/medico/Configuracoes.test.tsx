// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Configuracoes } from '@/components/medico/Configuracoes';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const resumoCheio = {
  procedimentos: 12,
  demonstrativos: 4,
  notas_fiscais: 3,
  documentos: 8,
  registros_financeiros: 6,
  entradas_pendentes: 2,
};
const resumoVazio = {
  procedimentos: 0,
  demonstrativos: 0,
  notas_fiscais: 0,
  documentos: 0,
  registros_financeiros: 0,
  entradas_pendentes: 0,
};

describe('Configurações da Área Médica', () => {
  const recarregar = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(globalThis.crypto, 'randomUUID', {
      configurable: true,
      value: () => '75baa2e5-e35b-46ea-83a9-e77c74e1a055',
    });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('mostra indicadores reais e mantém a confirmação desabilitada até cumprir as duas condições', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(JSON.stringify(resumoCheio), { status: 200 })),
    );
    render(<Configuracoes recarregar={recarregar} />);
    expect(await screen.findByText('12')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reiniciar dados da área médica' }));
    const confirmar = screen.getByRole('button', { name: 'Confirmar reinicialização' });
    expect(confirmar).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.change(screen.getByLabelText(/Digite/), { target: { value: 'reiniciar' } });
    expect(confirmar).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Digite/), { target: { value: 'REINICIAR' } });
    expect(confirmar).toBeEnabled();
  });

  it('atualiza os indicadores e o estado global depois do sucesso', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(resumoCheio), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ operacao_id: '75baa2e5-e35b-46ea-83a9-e77c74e1a055', contagens: {} }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify(resumoVazio), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    render(<Configuracoes recarregar={recarregar} />);
    await screen.findByText('12');
    fireEvent.click(screen.getByRole('button', { name: 'Reiniciar dados da área médica' }));
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.change(screen.getByLabelText(/Digite/), { target: { value: 'REINICIAR' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar reinicialização' }));
    await waitFor(() => expect(recarregar).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      '/api/medico/dados/reiniciar',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
