import { createHash } from 'node:crypto';
import { getServerSupabase } from '@/lib/db/supabase';
import { demonstrativoDoUsuario } from './service';
import { envioDaNota } from './mensagens';
import { lerOriginalRecebido } from './documentos';
import { validarNfseNacional } from './validacao-fiscal';
import { empresaMedicaCompleta, hospitalFiscalmenteCompleto } from './identificacao-fiscal';

type Evidencia = {
  documento_id: string;
  modo: 'manual' | 'independente';
  sha256: string;
  fonte: string | null;
  destinatario_autorizado: string | null;
  dados: Record<string, unknown>;
};

export async function evidenciasDeNotas(userId: string, ids: string[]) {
  if (!ids.length) return [];
  const db = getServerSupabase();
  const resultados: (Evidencia & { demonstrativo_id: string })[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const { data, error } = await db.from('medico_nota_evidencias')
      .select('documento_id,demonstrativo_id,modo,sha256,fonte,destinatario_autorizado,dados')
      .eq('user_id', userId).in('demonstrativo_id', ids.slice(i, i + 50));
    if (error) throw new Error('Evidências de encaminhamento indisponíveis.');
    resultados.push(...(data ?? []) as typeof resultados);
  }
  return resultados;
}

export async function prepararEncaminhamentoComEvidencia(userId: string, id: string, autorizado: boolean) {
  const db = getServerSupabase();
  const [alvo, [evidencia]] = await Promise.all([demonstrativoDoUsuario(userId, id), evidenciasDeNotas(userId, [id])]);
  if (!alvo || !evidencia || evidencia.modo !== (autorizado ? 'manual' : 'independente')) return null;
  const { d, hospital } = alvo;
  if (d.conferencia_documental || d.exemplo || hospital.exemplo || d.tipo !== 'hospital' || !d.nota_emitida_em || !d.nota_numero
      || d.nota_enviada_em || d.contestacao_aberta || (!autorizado && (!hospital.encaminhar_nota_auto || !d.chave_fiscal))) return null;
  const cadastro = await db.from('medico_config').select('medico_nome,empresa_nome,empresa_cnpj').eq('user_id', userId).maybeSingle();
  if (cadastro.error || !cadastro.data) return null;
  // Encaminhamento automático usa exclusivamente o endereço cadastrado para notas.
  if (!hospital.email_notas?.trim()) return null;
  const mensagem = envioDaNota(d, hospital, cadastro.data);
  const destino = mensagem.para.trim().toLowerCase();
  const anexo = await lerOriginalRecebido(userId, evidencia.documento_id);
  if (!anexo || createHash('sha256').update(anexo.buf).digest('hex') !== evidencia.sha256) return null;
  return { ...mensagem, anexo, conferirAntesDoSmtp: async () => {
    if (autorizado) {
      if (evidencia.destinatario_autorizado !== destino) return false;
    } else {
      if (!cadastro.data || !empresaMedicaCompleta(cadastro.data)
          || !hospitalFiscalmenteCompleto(hospital) || !d.nota_pedida_em) return false;
      const fiscal = await validarNfseNacional(userId, anexo.buf, {
        emitente: cadastro.data.empresa_cnpj, tomador: hospital.cnpj ?? '', razao: hospital.razao_social ?? '',
        total: d.valor_total, pedidoEm: d.nota_pedida_em, referencia: d.referencia, emitenteRazao: cadastro.data.empresa_nome,
      });
      if (!fiscal.ok) {
        if ((fiscal.situacao === 'cancelada' || fiscal.situacao === 'substituida') && fiscal.chave === d.chave_fiscal) {
          await db.from('medico_demonstrativos').update({ contestacao_aberta: true })
            .eq('user_id', userId).eq('id', id).eq('chave_fiscal', fiscal.chave);
        }
        return false;
      }
      if (fiscal.fonte !== evidencia.fonte || fiscal.dados.chave !== d.chave_fiscal
          || fiscal.dados.numero !== d.nota_numero || fiscal.dados.emitidaEm !== d.nota_emitida_em
          || fiscal.dados.liquidoCentavos !== Math.round((d.nota_liquido ?? -1) * 100)
          || Object.entries(fiscal.dados).some(([k, v]) => k !== 'consultadaEm' && evidencia.dados[k] !== v)) return false;
    }
    const [atual, [registro], agenda, documento] = await Promise.all([
      demonstrativoDoUsuario(userId, id), evidenciasDeNotas(userId, [id]),
      db.from('medico_automacao_config').select('estado').eq('user_id', userId).maybeSingle(),
      db.from('medico_documentos').select('id').eq('user_id', userId).eq('id', evidencia.documento_id)
        .eq('demonstrativo_id', id).eq('tipo', 'nota').maybeSingle(),
    ]);
    if (!atual || !registro || agenda.error || agenda.data?.estado !== 'ativa' || documento.error || !documento.data
        || atual.d.exemplo || atual.hospital.exemplo || atual.d.tipo !== 'hospital'
        || atual.d.conferencia_documental || atual.d.nota_enviada_em || atual.d.contestacao_aberta
        || registro.documento_id !== evidencia.documento_id || registro.sha256 !== evidencia.sha256
        || registro.modo !== evidencia.modo || atual.d.hospital_id !== d.hospital_id
        || atual.d.nota_numero !== d.nota_numero || atual.d.nota_emitida_em !== d.nota_emitida_em
        || atual.d.valor_total !== d.valor_total || atual.d.nota_liquido !== d.nota_liquido
        || atual.hospital.email_notas?.trim().toLowerCase() !== destino) return false;
    if (autorizado) {
      return registro.destinatario_autorizado === destino && registro.dados.hospitalId === d.hospital_id
        && registro.dados.numero === d.nota_numero && registro.dados.emitidaEm === d.nota_emitida_em
        && registro.dados.bruto === d.valor_total && registro.dados.liquido === d.nota_liquido;
    }
    if (!atual.hospital.encaminhar_nota_auto || atual.d.chave_fiscal !== d.chave_fiscal
        || atual.hospital.cnpj !== hospital.cnpj || atual.hospital.razao_social !== hospital.razao_social
        || atual.d.referencia !== d.referencia || atual.d.nota_pedida_em !== d.nota_pedida_em) return false;
    const salvo = await db.from('medico_nota_evidencias').update({ revalidada_em: new Date().toISOString() })
      .eq('user_id', userId).eq('documento_id', evidencia.documento_id).eq('sha256', evidencia.sha256).select('documento_id').maybeSingle();
    return !salvo.error && !!salvo.data;
  } };
}
