'use client';

import { useId } from 'react';
import { AVISO_CNPJ_INVALIDO, cnpjPreenchidoInvalido } from '@/lib/medico/identificacao-fiscal';
import { formatarCnpj } from '@/lib/validators/cnpj';
import { CAMPO, ROTULO } from './ui';

export function CampoCnpj({ rotulo, valor, alterar, className }: {
  rotulo: string;
  valor: string;
  alterar: (valor: string) => void;
  className?: string;
}) {
  const id = useId();
  const invalido = cnpjPreenchidoInvalido(valor);
  return (
    <div className={className}>
      <label htmlFor={id} className={ROTULO}>{rotulo}</label>
      <input id={id} value={valor} className={CAMPO} autoCapitalize="characters" spellCheck={false}
        aria-invalid={invalido} aria-describedby={invalido ? `${id}-erro` : undefined}
        onChange={(event) => alterar(event.target.value)}
        onBlur={() => { if (!invalido) alterar(formatarCnpj(valor)); }} />
      {invalido && <p id={`${id}-erro`} className="mt-1 text-xs text-red-700">{AVISO_CNPJ_INVALIDO}</p>}
    </div>
  );
}
