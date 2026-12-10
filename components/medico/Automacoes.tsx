'use client';

import { ArrowRight, Bot, CheckCircle2, Clock, Loader2, Pause, Play, RotateCw } from 'lucide-react';

import type { AutomationOverview, AutomationState } from '@/lib/medico/types';

import { PassoAPassoAutomacao } from './PassoAPassoAutomacao';
import { CARTAO, type PropsDaAba } from './ui';

const dataHora = (iso: string | null) =>
  iso ? new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso)) : 'Ainda não rodou';

const ESTADO: Record<AutomationState, { rotulo: string; cor: string }> = {
  ativa: { rotulo: 'Ligada', cor: 'text-emerald-300' },
  executando: { rotulo: 'Verificando agora', cor: 'text-sky-200' },
  pausada: { rotulo: 'Pausada', cor: 'text-amber-200' },
  inativa: { rotulo: 'Desligada', cor: 'text-white' },
  incompleta: { rotulo: 'Falta configurar', cor: 'text-amber-200' },
  desativada_servidor: { rotulo: 'Desativada no servidor', cor: 'text-amber-200' },
  indisponivel_conta: { rotulo: 'Indisponível nesta conta', cor: 'text-amber-200' },
  erro: { rotulo: 'Tentando de novo', cor: 'text-amber-200' },
};

const DESTINO_ROTULO = { cadastros: 'Abrir Cadastros', integracoes: 'Abrir Integrações', banco: 'Abrir Banco' } as const;

export function Automacoes({
  estado,
  irPara,
  ocupado,
  gerenciar,
}: PropsDaAba & { ocupado: boolean; gerenciar: (acao: 'ativar' | 'pausar' | 'executar') => void }) {
  const automacao: AutomationOverview = estado.automacao;
  const ativa = automacao.status === 'ativa' || automacao.status === 'executando' || automacao.status === 'erro';
  const podeAtivar = automacao.agendador_disponivel && automacao.fluxos.some((f) => f.operacional);
  const prontos = automacao.fluxos.filter((f) => f.operacional).length;

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <header>
        <p className="text-sm font-semibold text-medico">Área Médica</p>
        <h1 className="mt-1 text-3xl font-semibold tracking-tight text-neutral-950">Automações</h1>
        <p className="mt-2 max-w-3xl text-sm text-neutral-600">
          Com a automação ligada, o sistema confere notas, pagamentos e pendências mesmo com o app fechado.
        </p>
      </header>

      {!!automacao.financeiro?.length && <section className={CARTAO} aria-labelledby="automacoes-financeiras">
        <h2 id="automacoes-financeiras" className="font-semibold">Envios financeiros</h2>
        <dl className="mt-3 divide-y">
          {automacao.financeiro.map((fluxo) => <div key={fluxo.id} className="grid gap-1 py-2 text-sm sm:grid-cols-2">
            <dt>{fluxo.nome}</dt>
            <dd>{fluxo.habilitada ? 'Habilitada · ' : ''}{fluxo.situacao}
              {fluxo.ultimo_envio && <span className="block text-muted-foreground">Último aceite SMTP no histórico recente: {dataHora(fluxo.ultimo_envio)}</span>}
            </dd>
          </div>)}
        </dl>
      </section>}

      <section className={`${CARTAO} bg-gradient-to-br from-medico-escuro to-medico text-white ring-0`} aria-labelledby="status-geral">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex items-center gap-3">
              <Bot className="h-7 w-7" aria-hidden />
              <h2 id="status-geral" className="text-xl font-semibold">
                Situação
              </h2>
            </div>
            <dl className="mt-5 grid gap-4 text-sm sm:grid-cols-3">
              <div>
                <dt className="text-white/65">Automação</dt>
                <dd className={`mt-1 font-semibold ${ESTADO[automacao.status].cor}`}>{ESTADO[automacao.status].rotulo}</dd>
              </div>
              <div>
                <dt className="text-white/65">Última verificação</dt>
                <dd className="mt-1 font-semibold">{dataHora(automacao.ultima_execucao_em)}</dd>
              </div>
              <div>
                <dt className="text-white/65">Próxima</dt>
                <dd className="mt-1 font-semibold">{automacao.proxima_execucao_em && ativa ? dataHora(automacao.proxima_execucao_em) : 'Sem agendamento'}</dd>
              </div>
            </dl>
            {automacao.status === 'erro' && automacao.ultimo_erro && (
              <p className="mt-4 max-w-2xl rounded-2xl bg-white/10 px-4 py-3 text-sm text-white/90 ring-1 ring-white/15">{automacao.ultimo_erro}</p>
            )}
            {automacao.ultimo_resultado === 'sucesso' && (
              <p className="mt-4 text-sm text-white/80">
                Última verificação: <strong>{(automacao.ultimo_resumo.atencoes ?? 0) > 0 ? `${automacao.ultimo_resumo.atencoes} item(ns) para você olhar` : 'tudo em dia'}</strong>
              </p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={ocupado || (!ativa && !podeAtivar)}
              onClick={() => gerenciar(ativa ? 'pausar' : 'ativar')}
              className="inline-flex h-11 items-center gap-2 rounded-full bg-white px-5 text-sm font-semibold text-medico disabled:cursor-not-allowed disabled:opacity-50"
            >
              {ocupado ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : ativa ? <Pause className="h-4 w-4" aria-hidden /> : <Play className="h-4 w-4" aria-hidden />}
              {ativa ? 'Pausar automação' : 'Ligar automação'}
            </button>
            <button
              type="button"
              disabled={ocupado || (!ativa && !automacao.fluxos.some((f) => f.operacional))}
              onClick={() => gerenciar('executar')}
              className="inline-flex h-11 items-center gap-2 rounded-full bg-white/10 px-5 text-sm font-semibold text-white ring-1 ring-white/25 hover:bg-white/15 disabled:opacity-50"
            >
              <RotateCw className="h-4 w-4" aria-hidden /> Verificar agora
            </button>
          </div>
        </div>
        {ativa && <p className="mt-4 text-sm text-white/80">Os documentos recebidos por e-mail são processados na próxima rodada automática.</p>}
        {!ativa && !podeAtivar && automacao.agendador_disponivel && (
          <p className="mt-5 rounded-2xl bg-white/10 px-4 py-3 text-sm ring-1 ring-white/15">Para ligar, conclua pelo menos o primeiro passo abaixo (cadastrar um hospital).</p>
        )}
        {!automacao.agendador_disponivel && (
          <p className="mt-5 rounded-2xl bg-white/10 px-4 py-3 text-sm ring-1 ring-white/15">
            As verificações agendadas estão indisponíveis para esta conta. Você pode executar a verificação manual por aqui.
          </p>
        )}
      </section>

      <PassoAPassoAutomacao estado={estado} irPara={irPara} />

      <section className={CARTAO} aria-labelledby="fluxos-disponiveis">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="fluxos-disponiveis" className="text-xl font-semibold">
            O que o sistema confere
          </h2>
          <span className="text-sm text-neutral-500">
            {prontos} de {automacao.fluxos.length} funcionando
          </span>
        </div>
        <ul className="mt-5 grid gap-3 md:grid-cols-2">
          {automacao.fluxos.map((fluxo) => {
            const ultima = automacao.historico.find((item) => item.automacao === fluxo.nome && item.status !== 'erro');
            return (
              <li key={fluxo.id} className="rounded-2xl border border-neutral-200 p-4">
                <div className="flex items-start gap-3">
                  {fluxo.operacional ? (
                    <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" aria-hidden />
                  ) : (
                    <Clock className="mt-0.5 h-5 w-5 shrink-0 text-amber-500" aria-hidden />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-semibold">{fluxo.nome}</h3>
                      <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${fluxo.operacional ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-900'}`}>
                        {fluxo.operacional ? 'Funcionando' : 'Falta um passo'}
                      </span>
                    </div>
                    <p className="mt-1 text-sm text-neutral-600">{fluxo.descricao}</p>
                    {fluxo.operacional && ultima && (
                      <p className="mt-2 text-xs text-neutral-500">
                        {dataHora(ultima.created_at)}: {ultima.resultado}
                      </p>
                    )}
                    {!fluxo.operacional && fluxo.dependencia && <p className="mt-2 text-sm text-amber-800">{fluxo.dependencia}</p>}
                    {!fluxo.operacional && fluxo.destino && irPara && (
                      <button type="button" onClick={() => irPara(fluxo.destino!)} className="mt-2 inline-flex items-center gap-1 text-sm font-semibold text-medico hover:underline">
                        {DESTINO_ROTULO[fluxo.destino]} <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                      </button>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      <section className={CARTAO} aria-labelledby="historico-automacao">
        <h2 id="historico-automacao" className="text-xl font-semibold">
          Histórico
        </h2>
        {automacao.historico.length === 0 ? (
          <p className="mt-5 rounded-2xl bg-neutral-50 p-5 text-sm text-neutral-500">Nenhuma verificação ainda. Ligue a automação para começar.</p>
        ) : (
          <ul className="mt-4 divide-y divide-neutral-200">
            {automacao.historico.map((item) => (
              <li key={item.id} className="flex gap-3 py-4">
                <span className={`mt-1 h-2.5 w-2.5 shrink-0 rounded-full ${item.status === 'sucesso' ? 'bg-emerald-500' : item.status === 'atencao' ? 'bg-amber-500' : 'bg-neutral-300'}`} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <p className="font-semibold">{item.automacao}</p>
                    <time className="text-xs text-neutral-500">{dataHora(item.created_at)}</time>
                  </div>
                  <p className="mt-1 text-sm text-neutral-600">{item.descricao}</p>
                  <p className="mt-1 text-sm font-medium text-neutral-900">{item.resultado}</p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
