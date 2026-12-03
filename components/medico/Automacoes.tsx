'use client';

import { AlertCircle, ArrowRight, Bot, CheckCircle2, ExternalLink, Loader2, Pause, Play, RotateCw, XCircle } from 'lucide-react';
import Link from 'next/link';
import type { MouseEventHandler } from 'react';

import type { AutomationOverview } from '@/lib/medico/types';
import { CARTAO } from './ui';

const dataHora = (iso: string | null) => iso ? new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso)) : 'Ainda não executada';

const INTEGRACOES = '/area-medica?aba=integracoes';
type AcaoDeConfiguracao = { href: string; rotulo: string };

const ACOES_DE_CONFIGURACAO: Readonly<Partial<Record<string, AcaoDeConfiguracao>>> = {
  emails_hospitais: { href: `${INTEGRACOES}#encaminhamento-de-email`, rotulo: 'Ir para configuração' },
  anexos_demonstrativos: { href: `${INTEGRACOES}#recebimento-de-email`, rotulo: 'Configurar entrada de e-mail' },
};

function RodapeDeConfiguracao({ acao, aoAbrirIntegracoes }: { acao: AcaoDeConfiguracao; aoAbrirIntegracoes: MouseEventHandler<HTMLAnchorElement> }) {
  return (
    <footer className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-neutral-200 pt-2">
      <Link href={INTEGRACOES} onClick={aoAbrirIntegracoes} className="inline-flex min-h-9 items-center gap-2 px-2 text-sm font-medium text-medico underline-offset-2 hover:underline">
        <ExternalLink className="h-4 w-4 shrink-0" aria-hidden />
        Abrir Integrações
      </Link>
      <Link href={acao.href} onClick={aoAbrirIntegracoes} className="ml-auto inline-flex min-h-9 items-center gap-2 rounded-full bg-medico px-4 py-1.5 text-sm font-semibold text-white transition hover:bg-medico-escuro">
        {acao.rotulo}
        <ArrowRight className="h-4 w-4 shrink-0" aria-hidden />
      </Link>
    </footer>
  );
}

export function Automacoes({ automacao, ocupado, gerenciar, aoAbrirIntegracoes }: {
  automacao: AutomationOverview;
  ocupado: boolean;
  gerenciar: (acao: 'ativar' | 'pausar' | 'executar') => void;
  aoAbrirIntegracoes: MouseEventHandler<HTMLAnchorElement>;
}) {
  const ativa = automacao.status === 'ativa' || automacao.status === 'executando';
  const podeAtivar = automacao.agendador_disponivel && automacao.fluxos.some((f) => f.operacional);
  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <header>
        <p className="text-sm font-semibold text-medico">Área Médica</p>
        <h1 className="mt-1 text-3xl font-semibold tracking-tight text-neutral-950">Automações</h1>
        <p className="mt-2 max-w-3xl text-sm text-neutral-600">Acompanhe as verificações que funcionam mesmo com o navegador fechado. A automação só analisa fluxos já configurados e autorizados.</p>
      </header>

      <section className={`${CARTAO} bg-gradient-to-br from-medico-escuro to-medico text-white ring-0`} aria-labelledby="status-geral">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex items-center gap-3"><Bot className="h-7 w-7" aria-hidden /><h2 id="status-geral" className="text-xl font-semibold">Status geral</h2></div>
            <dl className="mt-5 grid gap-4 text-sm sm:grid-cols-3">
              <div>
                <dt className="text-white/65">Estado</dt>
                <dd className={`mt-1 font-semibold capitalize ${automacao.status === 'inativa' ? 'text-red-300' : ''}`}>{automacao.status}</dd>
              </div>
              <div><dt className="text-white/65">Última execução</dt><dd className="mt-1 font-semibold">{dataHora(automacao.ultima_execucao_em)}</dd></div>
              <div><dt className="text-white/65">Próxima execução</dt><dd className="mt-1 font-semibold">{automacao.proxima_execucao_em ? dataHora(automacao.proxima_execucao_em) : 'Sem agendamento'}</dd></div>
            </dl>
            {automacao.ultimo_resultado && <p className="mt-4 text-sm text-white/80">Último resultado: <strong>{automacao.ultimo_resultado === 'sucesso' ? `${automacao.ultimo_resumo.atencoes ?? 0} item(ns) para revisar` : automacao.ultimo_erro || 'falha na verificação'}</strong></p>}
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={ocupado || (!ativa && !podeAtivar)} onClick={() => gerenciar(ativa ? 'pausar' : 'ativar')} className="inline-flex h-11 items-center gap-2 rounded-full bg-white px-5 text-sm font-semibold text-medico disabled:cursor-not-allowed disabled:opacity-50">{ocupado ? <Loader2 className="h-4 w-4 animate-spin" /> : ativa ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}{ativa ? 'Pausar automação' : 'Ativar automação'}</button>
            <button type="button" disabled={ocupado || !ativa} onClick={() => gerenciar('executar')} className="inline-flex h-11 items-center gap-2 rounded-full bg-white/10 px-5 text-sm font-semibold text-white ring-1 ring-white/25 hover:bg-white/15 disabled:opacity-50"><RotateCw className="h-4 w-4" /> Executar agora</button>
          </div>
        </div>
        {!automacao.agendador_disponivel && <p className="mt-5 flex items-center gap-2 rounded-2xl bg-red-400/15 px-4 py-3 text-sm ring-1 ring-red-200/20"><AlertCircle className="h-4 w-4 shrink-0" /> O agendador do servidor está indisponível; a automação não será mostrada como operacional.</p>}
      </section>

      <section className={CARTAO} aria-labelledby="fluxos-disponiveis">
        <h2 id="fluxos-disponiveis" className="text-xl font-semibold">Automações disponíveis</h2>
        <p className="mt-1 text-sm text-neutral-500">Somente fluxos realmente implementados aparecem como operacionais.</p>
        <ul className="mt-5 grid gap-3 md:grid-cols-2">
          {automacao.fluxos.map((fluxo) => {
            const ultima = automacao.historico.find((item) => item.automacao === fluxo.nome);
            const acao = !fluxo.operacional && ACOES_DE_CONFIGURACAO[fluxo.id];
            return (
            <li key={fluxo.id} className="flex flex-col rounded-2xl border border-neutral-200 p-4">
              <div className="flex items-start gap-3">
                {fluxo.operacional ? <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" aria-hidden /> : <XCircle className="mt-0.5 h-5 w-5 shrink-0 text-neutral-400" aria-hidden />}
                <div><div className="flex flex-wrap items-center gap-2"><h3 className="font-semibold">{fluxo.nome}</h3><span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${fluxo.operacional ? 'bg-emerald-100 text-emerald-800' : 'bg-neutral-100 text-neutral-600'}`}>{fluxo.operacional ? 'Operacional' : 'Pendente'}</span></div><p className="mt-1 text-sm text-neutral-600">{fluxo.descricao}</p><p className="mt-2 text-xs text-neutral-500">Última execução: {ultima ? dataHora(ultima.created_at) : 'ainda não executada'}</p>{fluxo.dependencia && <p className="mt-2 text-xs font-medium text-amber-700">{fluxo.dependencia}</p>}</div>
              </div>
              {acao && <div className="mt-auto"><RodapeDeConfiguracao acao={acao} aoAbrirIntegracoes={aoAbrirIntegracoes} /></div>}
            </li>
          )})}
        </ul>
      </section>

      <section className={CARTAO} aria-labelledby="historico-automacao">
        <h2 id="historico-automacao" className="text-xl font-semibold">Histórico de atividades</h2>
        {automacao.historico.length === 0 ? <p className="mt-5 rounded-2xl bg-neutral-50 p-5 text-sm text-neutral-500">Nenhuma verificação registrada ainda.</p> : <ul className="mt-4 divide-y divide-neutral-200">{automacao.historico.map((item) => <li key={item.id} className="flex gap-3 py-4"><span className={`mt-1 h-2.5 w-2.5 shrink-0 rounded-full ${item.status === 'sucesso' ? 'bg-emerald-500' : item.status === 'atencao' ? 'bg-amber-500' : 'bg-red-500'}`} /><div className="min-w-0 flex-1"><div className="flex flex-wrap items-baseline justify-between gap-2"><p className="font-semibold">{item.automacao}</p><time className="text-xs text-neutral-500">{dataHora(item.created_at)}</time></div><p className="mt-1 text-sm text-neutral-600">{item.descricao}</p><p className="mt-1 text-sm font-medium text-neutral-900">{item.resultado}</p></div></li>)}</ul>}
      </section>
    </div>
  );
}
