'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { podeLerDocumentoParaImportacao } from '@/lib/medico/inicio';
import type { LeituraOriginal } from '@/lib/medico/importacoes';
import type { Documento, Entrada, Hospital } from '@/lib/medico/types';
import { Previa } from './ImportadorDocumentos';
import { Botao, CAMPO, chamar, ROTULO, Selo } from './ui';

type Leitura = { fase: 'processando' | 'importado' | 'falha'; mensagem?: string } | LeituraOriginal;

export function ProcessarOriginais({ documentos, hospitais, importacoes, recarregar, automatico = false, pendentesDoInicio, previaCompacta = false }: {
  documentos: Documento[];
  hospitais: Hospital[];
  importacoes: Entrada[];
  recarregar: () => Promise<void>;
  automatico?: boolean;
  pendentesDoInicio?: string[];
  previaCompacta?: boolean;
}) {
  const [leituras, setLeituras] = useState<Record<string, Leitura>>({});
  const [contextos, setContextos] = useState<Record<string, { hospitalId?: string; competencia?: string }>>({});
  const emCurso = useRef(false);
  const trabalhadoresIniciados = useRef(new Set<string>());
  const historico = new Map(importacoes.map((i) => [i.anexos_guardados?.[0]?.id, i]));
  const arquivos = documentos.filter((d) => podeLerDocumentoParaImportacao(d) && (d.origem !== 'inbound' || historico.has(d.id)))
    .sort((a, b) => Number(b.tipo === 'cirurgias') - Number(a.tipo === 'cirurgias'));
  const pendente = pendentesDoInicio
    ? documentos.some((d) => d.tipo === 'cirurgias' && pendentesDoInicio.includes(d.id))
    : arquivos.some((d) => d.tipo === 'cirurgias' && !historico.get(d.id)?.tratado_em
      && !['importado', 'duplicado'].includes(fase(leituras[d.id]) ?? ''));

  const ler = useCallback(async (documentoId: string, contexto?: { hospitalId?: string; competencia?: string }) => {
    if (emCurso.current) return;
    emCurso.current = true;
    trabalhadoresIniciados.current.add(documentoId);
    setLeituras((atual) => ({ ...atual, [documentoId]: { fase: 'processando' } }));
    const r = await chamar<LeituraOriginal>('POST', '/importacoes/original', { documentoId, ...contexto });
    emCurso.current = false;
    setLeituras((atual) => ({ ...atual, [documentoId]: r.ok ? r.dados : { fase: 'falha', mensagem: r.mensagem } }));
  }, []);

  const proximo = automatico ? arquivos.find((d) => !d.demonstrativo_id && !historico.get(d.id)?.tratado_em
    && !leituras[d.id] && (d.tipo === 'cirurgias' || !pendente))?.id : undefined;
  useEffect(() => {
    if (proximo && !trabalhadoresIniciados.current.has(proximo) && !emCurso.current) void ler(proximo);
  }, [proximo, leituras, ler]);

  async function confirmar(documentoId: string, importacaoId: string) {
    if (emCurso.current) return;
    emCurso.current = true;
    setLeituras((atual) => ({ ...atual, [documentoId]: { fase: 'processando' } }));
    const r = await chamar('POST', `/importacoes/${importacaoId}`);
    emCurso.current = false;
    setLeituras((atual) => ({ ...atual, [documentoId]: r.ok ? { fase: 'importado' } : { fase: 'falha', mensagem: r.mensagem } }));
    if (r.ok) await recarregar();
  }

  if (!arquivos.length) return null;
  return (
    <section className="min-w-0 space-y-3" aria-label="Processamento de documentos">
      <h2 className="text-sm font-semibold">Processamento de documentos</h2>
      {pendente && arquivos.some((d) => d.tipo === 'demonstrativo' && !d.demonstrativo_id) &&
        <p className="text-xs text-muted-foreground">Confira as cirurgias primeiro para que o demonstrativo encontre os procedimentos correspondentes.</p>}
      {arquivos.map((documento) => {
        const leitura = leituras[documento.id];
        const registro = historico.get(documento.id);
        const reservada = registro?.processar_em && Date.parse(registro.processar_em) > Date.now();
        const status = documento.demonstrativo_id || registro?.tratado_em ? 'importado' : fase(leitura)
          ?? (reservada ? 'processando' : registro?.leitura ? 'aguardando_conferencia' : automatico ? 'aguardando' : 'recebido');
        const revisao = leitura && 'estado' in leitura && leitura.estado === 'aguardando_conferencia' ? leitura : null;
        const previa = revisao?.previa;
        const sugestoes = revisao?.sugestoes;
        const contexto = contextos[documento.id] ?? {};
        const hospitalId = contexto.hospitalId ?? sugestoes?.hospitalId ?? '';
        const competencia = contexto.competencia ?? sugestoes?.competencia ?? '';
        const podeConfirmar = !!previa?.linhas.length && !previa.motivo
          && previa.hospital_id === hospitalId && previa.competencia === competencia
          && previa.linhas.every((l) => ['novo', 'duplicado'].includes(l.situacao));
        const bloqueada = Object.values(leituras).some((l) => fase(l) === 'processando')
          || (automatico && pendente && documento.tipo === 'demonstrativo');
        return (
          <article key={documento.id} className="min-w-0 space-y-3 rounded-2xl border border-border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <a className="break-all font-medium underline" href={`/api/medico/documentos/${documento.id}`}>{documento.nome}</a>
              <span aria-live="polite"><Selo cor={status === 'importado' ? 'verde' : status === 'falha' ? 'vermelho' : 'amarelo'}>{ROTULOS[status]}</Selo></span>
            </div>
            {leitura?.mensagem && <p role={status === 'falha' ? 'alert' : undefined} className="text-xs text-muted-foreground">{leitura.mensagem}</p>}
            {reservada && !leitura && <p className="text-xs text-muted-foreground">Outra sessão está processando este arquivo. Atualize a página para conferir o resultado.</p>}
            {sugestoes?.hospital && <p className="text-xs">Hospital no documento: {sugestoes.hospital}</p>}
            {sugestoes?.dadosHospital && (
              <p className="text-xs text-muted-foreground">
                Dados para conferir em Cadastros: {[sugestoes.dadosHospital.razaoSocial, sugestoes.dadosHospital.cnpj].filter(Boolean).join(' · ')}.
              </p>
            )}
            {sugestoes?.tipo && (
              <div className="grid gap-2 sm:grid-cols-2">
                <label><span className={ROTULO}>Hospital</span><select className={CAMPO} value={hospitalId}
                  onChange={(e) => setContextos({ ...contextos, [documento.id]: { ...contexto, hospitalId: e.target.value } })}>
                  <option value="">Escolha um hospital</option>
                  {hospitais.filter((h) => !h.exemplo).map((h) => <option key={h.id} value={h.id}>{h.nome}</option>)}
                </select></label>
                <label><span className={ROTULO}>Competência</span><input type="month" className={CAMPO} value={competencia}
                  onChange={(e) => setContextos({ ...contextos, [documento.id]: { ...contexto, competencia: e.target.value } })} /></label>
              </div>
            )}
            {previa && <Previa previa={previa} compacta={previaCompacta} />}
            {status !== 'importado' && status !== 'duplicado' && status !== 'processando' && (
              <div className={`flex flex-wrap gap-2 ${previaCompacta ? 'sm:justify-end' : ''}`}>
                <Botao tipo="secundario" desabilitado={bloqueada} onClick={() => void ler(documento.id, { hospitalId, competencia })}>
                  {leitura || registro ? 'Reprocessar original' : 'Ler original'}
                </Botao>
                {previa && <Botao desabilitado={bloqueada || !podeConfirmar} onClick={() => void confirmar(documento.id, previa.id)}>Confirmar importação</Botao>}
              </div>
            )}
          </article>
        );
      })}
    </section>
  );
}

function fase(leitura?: Leitura) {
  return leitura && ('fase' in leitura ? leitura.fase : leitura.estado);
}

const ROTULOS = {
  recebido: 'Recebido',
  aguardando: 'Aguardando processamento',
  processando: 'Processando',
  aguardando_conferencia: 'Aguardando conferência',
  importado: 'Importado',
  duplicado: 'Duplicado',
  falha: 'Falha no processamento',
};
