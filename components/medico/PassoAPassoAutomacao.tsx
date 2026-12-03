'use client';

import { ArrowRight, Check, Clock } from 'lucide-react';

import { passosParaAutomatizar } from '@/lib/medico/automacao-fluxos';
import type { EstadoMedico } from '@/lib/medico/types';

import type { PropsDaAba } from './ui';

// Passo a passo para deixar a Área Médica no automático. Cada linha diz o que
// falta e leva direto à tela onde se resolve. O que depende da 2B Supply
// aparece como "aguardando", nunca como erro.

export function PassoAPassoAutomacao({ estado, irPara, compacto = false }: { estado: EstadoMedico; irPara?: PropsDaAba['irPara']; compacto?: boolean }) {
  const passos = passosParaAutomatizar(estado);
  const feitos = passos.filter((p) => p.feito).length;

  return (
    <section className="rounded-3xl bg-medico/[0.04] p-4 ring-1 ring-medico/15 sm:p-6" aria-labelledby="passo-a-passo-automacao">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="passo-a-passo-automacao" className="text-base font-semibold">
          Passo a passo para deixar tudo no automático
        </h2>
        <span className="text-sm font-medium text-medico">
          {feitos} de {passos.length} prontos
        </span>
      </div>
      {!compacto && <p className="mt-1 text-sm text-neutral-600">Faça na ordem. Cada passo leva menos de 2 minutos; o botão abre a tela certa.</p>}
      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-medico/10">
        <div className="h-full rounded-full bg-medico transition-all" style={{ width: `${(feitos / passos.length) * 100}%` }} />
      </div>
      <ol className="mt-4 space-y-2">
        {passos.map((p, i) => (
          <li key={p.id} className="flex items-start gap-3 rounded-2xl bg-white p-3 ring-1 ring-black/[0.05]">
            <span
              className={`grid h-7 w-7 shrink-0 place-items-center rounded-full text-xs font-semibold ${
                p.feito ? 'bg-emerald-500 text-white' : p.quem === '2b' ? 'bg-amber-100 text-amber-800' : 'bg-medico/10 text-medico'
              }`}
            >
              {p.feito ? <Check className="h-4 w-4" aria-hidden /> : p.quem === '2b' ? <Clock className="h-3.5 w-3.5" aria-hidden /> : i + 1}
            </span>
            <div className="min-w-0 flex-1">
              <p className={`text-sm font-medium ${p.feito ? 'text-neutral-500' : 'text-neutral-950'}`}>{p.titulo}</p>
              {!p.feito && p.falta && <p className="mt-0.5 text-sm text-neutral-600">{p.falta}</p>}
              {!p.feito && p.quem === '2b' && <p className="mt-0.5 text-xs font-medium text-amber-700">Depende da 2B Supply. Você não precisa fazer nada.</p>}
            </div>
            {!p.feito && p.destino && irPara && (
              <button
                type="button"
                onClick={() => irPara(p.destino!)}
                className="inline-flex h-9 shrink-0 items-center gap-1 rounded-full bg-medico px-3 text-xs font-semibold text-white hover:bg-medico/90"
              >
                {p.quem === '2b' ? 'Ver' : 'Fazer agora'} <ArrowRight className="h-3.5 w-3.5" aria-hidden />
              </button>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
