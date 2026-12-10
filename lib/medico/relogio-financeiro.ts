import { getServerSupabase } from '@/lib/db/supabase';
import { hojeEmBrasilia } from '@/lib/vitrine/datas';

export async function agoraFinanceiro(): Promise<Date> {
  const { data, error } = await getServerSupabase().rpc('relogio_financeiro_medico');
  if (error || typeof data !== 'string' || !Number.isFinite(Date.parse(data))) {
    throw new Error('Relógio do banco indisponível para a automação financeira.');
  }
  return new Date(data);
}

export async function diaFinanceiro(): Promise<string> {
  return hojeEmBrasilia(await agoraFinanceiro());
}
