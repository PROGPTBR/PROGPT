import { getServerSupabase } from '@/lib/db/supabase';
import { diasEntre } from './conciliacao';
import { hojeEmBrasilia } from '@/lib/vitrine/datas';
import { demonstrativoTemCirurgiaPendente } from './agenda';
import type { Cirurgia, Demonstrativo, Hospital } from './types';

const centavos = (valor: number) => Math.round(valor * 100);

export function demonstrativoAptoParaNota(d: Demonstrativo, cirurgias: Cirurgia[], hoje: string): boolean {
  if (d.tipo !== 'hospital' || d.exemplo || d.contestacao_aberta || d.pago_em || (d.recebido_alocado ?? 0) > 0
      || !Number.isFinite(d.valor_total) || d.valor_total <= 0 || !d.itens.length
      || demonstrativoTemCirurgiaPendente(d, cirurgias, hoje)) return false;
  const vinculos = new Set<string>();
  let total = 0;
  for (const item of d.itens) {
    if (!item.cirurgia_id || vinculos.has(item.cirurgia_id) || item.valor == null || !Number.isFinite(item.valor) || item.valor < 0) return false;
    const cirurgia = cirurgias.find((c) => c.id === item.cirurgia_id);
    if (!cirurgia || cirurgia.exemplo || cirurgia.hospital_id !== d.hospital_id || cirurgia.demonstrativo_id !== d.id) return false;
    const previsto = cirurgia.previsto_revisado ? cirurgia.previsto_base_divergencia : cirurgia.valor;
    if (previsto != null && centavos(previsto) !== centavos(item.valor)) return false;
    vinculos.add(item.cirurgia_id);
    total += centavos(item.valor);
  }
  return total === centavos(d.valor_total);
}

function dataDeCorteContador() {
  const limite = process.env.AREA_MEDICA_CONTADOR_A_PARTIR_DE?.trim();
  if (!limite || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(limite)
    || !Number.isFinite(Date.parse(limite))) return null;
  const normalizada = limite.includes('.') ? limite : limite.replace('Z', '.000Z');
  return new Date(limite).toISOString() === normalizada ? limite : null;
}

export function controlesDoContadorConfigurados(): boolean {
  const escopo = process.env.AREA_MEDICA_DOCUMENTOS_ESCOPO;
  if (escopo) return escopo === 'demonstrativos' && process.env.AREA_MEDICA_RECEBER_NOTA_CONTADOR === 'true'
    && !!dataDeCorteContador();
  return !process.env.AREA_MEDICA_CONTADOR_A_PARTIR_DE?.trim() || !!dataDeCorteContador();
}

export async function origemLiberadaParaContador(userId: string, d: Demonstrativo): Promise<boolean> {
  if (!controlesDoContadorConfigurados()) return false;
  const limite = dataDeCorteContador();
  if (!limite) return true;
  if (!d.entrada_origem_id) return false;
  const { data, error } = await getServerSupabase().from('medico_entradas')
    .select('recebido_em,tratado_em,leitura').eq('user_id', userId).eq('id', d.entrada_origem_id)
    .eq('canal', 'email').eq('autenticacao_consultada', true).not('remetente_verificado', 'is', null).maybeSingle();
  return !error && !!data?.tratado_em && Date.parse(data.recebido_em) >= Date.parse(limite)
    && data.leitura?.demonstrativo_aplicado === d.id && !data.leitura?.duplicado;
}

export async function lembreteDoContadorPermitido(userId: string, d: Demonstrativo, hospital: Hospital, destino: string, hoje: string) {
  if (!destino || !d.nota_pedida_em || d.nota_emitida_em || d.nota_numero || d.nota_enviada_em || d.pago_em
      || d.contestacao_aberta || d.conferencia_documental || !hospital.lembrete_contador_auto
      || !await origemLiberadaParaContador(userId, d)) return null;
  const db = getServerSupabase();
  const fila = await db.from('medico_outbox').select('id,acao,status,enviado_em,destinatario,rodada')
    .eq('user_id', userId).eq('demonstrativo_id', d.id).in('acao', ['pedido_nota','lembrete_contador']);
  if (fila.error) return null;
  const pedido = (fila.data ?? []).find((o) => o.acao === 'pedido_nota' && o.rodada === 1 && o.status === 'enviado');
  if (!pedido?.enviado_em || pedido.destinatario?.trim().toLowerCase() !== destino.trim().toLowerCase()
    || diasEntre(hojeEmBrasilia(new Date(pedido.enviado_em)), hoje) < (hospital.contador_prazo ?? 3)) return null;
  const ids = (fila.data ?? []).filter((o) => o.status === 'enviado').map((o) => o.id);
  const resposta = await db.from('medico_entradas').select('id').eq('user_id', userId).is('tratado_em', null)
    .in('referencia_outbox', ids).limit(1);
  return resposta.error || resposta.data?.length ? null : pedido.id;
}
