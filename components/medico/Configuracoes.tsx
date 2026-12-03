'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Download,
  FileArchive,
  Loader2,
  ReceiptText,
  Stethoscope,
  WalletCards,
  X,
} from 'lucide-react';
import { toast } from 'sonner';

import type { PropsDaAba } from './ui';
import { Botao, CARTAO } from './ui';

type Resumo = {
  procedimentos: number;
  demonstrativos: number;
  notas_fiscais: number;
  documentos: number;
  registros_financeiros: number;
  entradas_pendentes: number;
};

const INDICADORES = [
  ['procedimentos', 'Procedimentos', Stethoscope],
  ['demonstrativos', 'Demonstrativos', ReceiptText],
  ['notas_fiscais', 'Notas fiscais', FileArchive],
  ['documentos', 'Documentos importados', Download],
  ['registros_financeiros', 'Registros financeiros', WalletCards],
  ['entradas_pendentes', 'Documentos a conferir', FileArchive],
] as const;

export function Configuracoes({ recarregar }: Pick<PropsDaAba, 'recarregar'>) {
  const [resumo, setResumo] = useState<Resumo | null>(null);
  const [carregandoResumo, setCarregandoResumo] = useState(true);
  const [modal, setModal] = useState(false);
  const [ciente, setCiente] = useState(false);
  const [texto, setTexto] = useState('');
  const [reiniciando, setReiniciando] = useState(false);
  const [operacaoId, setOperacaoId] = useState<string | null>(null);

  const carregarResumo = useCallback(async () => {
    setCarregandoResumo(true);
    try {
      const response = await fetch('/api/medico/dados/resumo', { cache: 'no-store' });
      const data = (await response.json().catch(() => ({}))) as Resumo & { message?: string };
      if (!response.ok) throw new Error(data.message);
      setResumo(data);
    } catch {
      toast.error('Não foi possível atualizar o resumo dos dados.');
    } finally {
      setCarregandoResumo(false);
    }
  }, []);

  useEffect(() => {
    void carregarResumo();
  }, [carregarResumo]);

  function abrirModal() {
    setCiente(false);
    setTexto('');
    setOperacaoId(null);
    setModal(true);
  }

  async function confirmar() {
    if (!ciente || texto !== 'REINICIAR' || reiniciando) return;
    setReiniciando(true);
    const id = operacaoId ?? crypto.randomUUID();
    setOperacaoId(id);
    try {
      const response = await fetch('/api/medico/dados/reiniciar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operacao_id: id, confirmacao: texto, ciente }),
      });
      const data = (await response.json().catch(() => ({}))) as { message?: string };
      if (!response.ok) throw new Error(data.message);
      await Promise.all([recarregar(), carregarResumo()]);
      setModal(false);
      toast.success(
        'Dados reiniciados com sucesso! Sua área médica está pronta para receber novos documentos.',
      );
    } catch (error) {
      toast.error(
        error instanceof Error && error.message
          ? error.message
          : 'Não foi possível concluir a reinicialização.',
      );
    } finally {
      setReiniciando(false);
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <header>
        <h2 className="text-2xl font-semibold tracking-tight">Configurações</h2>
        <p className="mt-1 text-sm text-neutral-500">
          Controle seus dados sem alterar sua conta ou suas integrações.
        </p>
      </header>

      <section className={CARTAO} aria-labelledby="gerenciamento-dados">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h3 id="gerenciamento-dados" className="text-lg font-semibold">
              Gerenciamento de dados
            </h3>
            <p className="mt-1 max-w-2xl text-sm text-neutral-500">
              Consulte o que está armazenado e baixe uma cópia protegida antes de fazer alterações.
            </p>
          </div>
          <a
            href="/api/medico/dados/exportar"
            download
            className="inline-flex h-10 items-center gap-2 rounded-full bg-neutral-100 px-4 text-sm font-semibold text-neutral-900 hover:bg-neutral-200"
          >
            <Download className="h-4 w-4" aria-hidden /> Exportar meus dados
          </a>
        </div>
        {carregandoResumo ? (
          <p className="mt-6 flex items-center gap-2 text-sm text-neutral-500">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Atualizando indicadores...
          </p>
        ) : resumo ? (
          <dl className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-3">
            {INDICADORES.map(([chave, rotulo, Icone]) => (
              <div key={chave} className="rounded-2xl bg-neutral-50 p-4 ring-1 ring-black/[0.04]">
                <dt className="flex items-center gap-2 text-xs font-medium text-neutral-500">
                  <Icone className="h-4 w-4" aria-hidden /> {rotulo}
                </dt>
                <dd className="mt-2 text-2xl font-semibold tabular-nums">{resumo[chave]}</dd>
              </div>
            ))}
          </dl>
        ) : null}
      </section>

      <section
        className="rounded-3xl border border-red-200 bg-red-50/70 p-4 sm:p-6"
        aria-labelledby="zona-atencao"
      >
        <div className="flex items-start gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-red-100 text-red-700">
            <AlertTriangle className="h-5 w-5" aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-xs font-bold uppercase tracking-wider text-red-700">
              Zona de atenção
            </p>
            <h3 id="zona-atencao" className="mt-1 text-lg font-semibold text-neutral-950">
              Reiniciar dados da área médica
            </h3>
            <p className="mt-1 max-w-2xl text-sm text-neutral-600">
              Remova seus registros operacionais e comece novamente o controle de procedimentos,
              documentos e recebimentos.
            </p>
            <p className="mt-2 text-sm font-medium text-neutral-700">
              Sua conta, assinatura, hospitais, integrações e automações serão preservados.
            </p>
            <div className="mt-4">
              <Botao tipo="perigo" onClick={abrirModal}>
                Reiniciar dados da área médica
              </Botao>
            </div>
          </div>
        </div>
      </section>

      {modal && (
        <div
          className="fixed inset-0 z-[70] grid place-items-center overflow-y-auto bg-black/50 p-4"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !reiniciando) setModal(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="titulo-reiniciar"
            className="my-6 w-full max-w-2xl rounded-3xl bg-white p-5 shadow-2xl sm:p-7"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-red-700">
                  Confirmação necessária
                </p>
                <h3 id="titulo-reiniciar" className="mt-1 text-xl font-semibold">
                  Reiniciar dados da área médica
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setModal(false)}
                disabled={reiniciando}
                aria-label="Fechar"
                className="rounded-full p-2 text-neutral-500 hover:bg-neutral-100"
              >
                <X className="h-5 w-5" aria-hidden />
              </button>
            </div>
            <div className="mt-5 grid gap-4 text-sm sm:grid-cols-2">
              <div className="rounded-2xl bg-red-50 p-4">
                <h4 className="font-semibold text-red-800">Será removido</h4>
                <ul className="mt-2 list-disc space-y-1 pl-4 text-neutral-700">
                  <li>Cirurgias e procedimentos</li>
                  <li>Demonstrativos, notas e recebimentos</li>
                  <li>Conciliações, pendências e cobranças</li>
                  <li>Documentos e resultados operacionais</li>
                  <li>Histórico de processamentos vinculados</li>
                </ul>
              </div>
              <div className="rounded-2xl bg-emerald-50 p-4">
                <h4 className="font-semibold text-emerald-800">Será preservado</h4>
                <ul className="mt-2 list-disc space-y-1 pl-4 text-neutral-700">
                  <li>Conta, perfil, assinatura e plano</li>
                  <li>Hospitais cadastrados</li>
                  <li>E-mail exclusivo e WhatsApp</li>
                  <li>Banco, credenciais e integrações</li>
                  <li>Configuração das automações e auditoria</li>
                </ul>
              </div>
            </div>
            <p className="mt-4 rounded-2xl bg-neutral-50 p-3 text-xs text-neutral-600">
              Antes da remoção, o sistema cria um backup privado, retido por 30 dias. Novos
              documentos recebidos durante a operação ficam separados para processamento posterior.
            </p>
            <label className="mt-5 flex items-start gap-3 text-sm">
              <input
                type="checkbox"
                checked={ciente}
                onChange={(e) => setCiente(e.target.checked)}
                disabled={reiniciando}
                className="mt-0.5 h-4 w-4 accent-red-600"
              />
              <span>Estou ciente de que meus registros operacionais serão removidos.</span>
            </label>
            <label className="mt-4 block text-sm font-medium" htmlFor="confirmacao-reiniciar">
              Digite <strong>REINICIAR</strong> para confirmar.
            </label>
            <input
              id="confirmacao-reiniciar"
              value={texto}
              onChange={(e) => setTexto(e.target.value)}
              disabled={reiniciando}
              autoComplete="off"
              className="mt-2 h-11 w-full rounded-2xl bg-neutral-100 px-4 text-sm outline-none ring-red-500 focus:bg-white focus:ring-2"
            />
            {reiniciando && (
              <p
                className="mt-4 flex items-center gap-2 text-sm font-medium text-red-700"
                role="status"
              >
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Reiniciando os dados da sua
                área médica...
              </p>
            )}
            <div className="mt-6 flex flex-wrap justify-end gap-2">
              <Botao tipo="secundario" desabilitado={reiniciando} onClick={() => setModal(false)}>
                Cancelar
              </Botao>
              <Botao
                tipo="perigo"
                ocupado={reiniciando}
                desabilitado={!ciente || texto !== 'REINICIAR'}
                onClick={() => void confirmar()}
              >
                Confirmar reinicialização
              </Botao>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
