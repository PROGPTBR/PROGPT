'use client';
import type { StatusMedico } from '@/lib/medico/status-medico';
import { Selo } from './ui';

export function StatusDoMedico({ status }: { status: StatusMedico }) {
  return <div>
    <Selo cor={status.cor}>{status.rotulo}</Selo>
    {status.detalhes?.length ? <ul className="mt-1 space-y-1 text-xs text-muted-foreground">
      {status.detalhes.map((detalhe) => <li key={detalhe}>{detalhe}</li>)}
    </ul> : null}
  </div>;
}
