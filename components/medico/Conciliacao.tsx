'use client';

import { useMemo, useState } from 'react';
import { Download, ExternalLink } from 'lucide-react';

import { statusMedico } from '@/lib/medico/status-medico';
import { competenciaBr } from '@/lib/medico/competencia';
import { StatusDoMedico } from './StatusDoMedico';
import { indicadoresDaConciliacao, linhasDaConciliacao, SITUACOES_CONCILIACAO, type SituacaoConciliacao } from '@/lib/medico/conciliacao-visao';
import { Botao, brl, CAMPO, CARTAO, dataBr, Selo, TD, TH, type PropsDaAba } from './ui';

const COR: Record<SituacaoConciliacao, 'verde' | 'azul' | 'amarelo' | 'vermelho' | 'neutro'> = {
  Conciliado: 'verde', Pago: 'verde', 'Aguardando demonstrativo': 'amarelo', 'Não localizado no demonstrativo': 'vermelho',
  'Autorização parcial': 'amarelo', 'Divergência de valores': 'vermelho', 'Procedimento não cadastrado': 'azul', 'Necessita de conferência': 'amarelo',
};

export function Conciliacao({ estado, hoje }: PropsDaAba) {
  const [hospital, setHospital] = useState('');
  const [inicio, setInicio] = useState('');
  const [fim, setFim] = useState('');
  const [competencia, setCompetencia] = useState('');
  const [situacao, setSituacao] = useState('');
  const [busca, setBusca] = useState('');
  const todas = useMemo(() => linhasDaConciliacao(estado, hoje), [estado, hoje]);
  const cirurgiasPorId = useMemo(() => new Map(estado.cirurgias.map((c) => [c.id, c])), [estado.cirurgias]);
  const linhas = useMemo(() => todas.filter((linha) =>
    (!hospital || linha.hospital_id === hospital)
    && (!inicio || !!linha.data && linha.data >= inicio)
    && (!fim || !!linha.data && linha.data <= fim)
    && (!competencia || linha.competencia_demonstrativo === competencia)
    && (!situacao || linha.situacao === situacao)
    && (!busca || `${linha.identificador} ${linha.paciente} ${linha.procedimento}`.toLocaleLowerCase('pt-BR').includes(busca.toLocaleLowerCase('pt-BR'))),
  ), [todas, hospital, inicio, fim, competencia, situacao, busca]);
  const indicadores = useMemo(() => indicadoresDaConciliacao(linhas), [linhas]);
  const competencias = [...new Set(todas.map((linha) => linha.competencia_demonstrativo).filter(Boolean))].sort().reverse();

  return <div className="space-y-4">
    <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-xl font-semibold">Conciliação de honorários</h2><p className="mt-1 text-sm text-muted-foreground">Compare as cirurgias realizadas com os demonstrativos recebidos e identifique procedimentos e valores pendentes.</p></div>
      <a href="/api/medico/conciliacao/exportar"><Botao tipo="secundario"><Download className="h-4 w-4" /> Exportar Excel</Botao></a></div>
    <div className="flex flex-wrap gap-2">
      <select className={`${CAMPO} !w-auto`} aria-label="Hospital" value={hospital} onChange={(e) => setHospital(e.target.value)}><option value="">Todos os hospitais</option>{estado.hospitais.map((h) => <option key={h.id} value={h.id}>{h.nome}</option>)}</select>
      <input className={`${CAMPO} !w-auto`} aria-label="Período inicial" type="date" value={inicio} onChange={(e) => setInicio(e.target.value)} />
      <input className={`${CAMPO} !w-auto`} aria-label="Período final" type="date" value={fim} onChange={(e) => setFim(e.target.value)} />
      <select className={`${CAMPO} !w-auto`} aria-label="Competência do demonstrativo" value={competencia} onChange={(e) => setCompetencia(e.target.value)}><option value="">Todas as competências</option>{competencias.map((c) => <option key={c} value={c}>{competenciaBr(c)}</option>)}</select>
      <select className={`${CAMPO} !w-auto`} aria-label="Situação da conciliação" value={situacao} onChange={(e) => setSituacao(e.target.value)}><option value="">Todas as situações</option>{SITUACOES_CONCILIACAO.map((s) => <option key={s}>{s}</option>)}</select>
      <input className={`${CAMPO} min-w-64 !w-auto flex-1`} placeholder="Paciente ou identificador" value={busca} onChange={(e) => setBusca(e.target.value)} />
    </div>
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
      {[['Cirurgias realizadas', indicadores.realizadas], ['Conciliadas', indicadores.conciliadas], ['Aguardando demonstrativo', indicadores.aguardando], ['Não localizadas', indicadores.nao_localizadas], ['Com divergências', indicadores.divergencias]].map(([rotulo, valor]) => <div key={rotulo} className={`${CARTAO} !p-4`}><p className="text-xs text-muted-foreground">{rotulo}</p><strong className="mt-1 block text-xl">{valor}</strong></div>)}
    </div>
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {[['Valor total previsto', brl(indicadores.previsto)], ['Valor total autorizado', brl(indicadores.autorizado)], ['Ainda não autorizado', brl(indicadores.nao_autorizado)], ['Honorários autorizados', indicadores.percentual === null ? 'Não calculado' : `${indicadores.percentual}%`]].map(([rotulo, valor]) => <div key={rotulo} className={`${CARTAO} !p-4`}><p className="text-xs text-muted-foreground">{rotulo}</p><strong className="mt-1 block text-xl">{valor}</strong></div>)}
    </div>
    {!indicadores.previstoConhecido && <p className="rounded-2xl bg-amber-500/10 px-4 py-3 text-sm text-amber-900">Há cirurgias sem valor previsto. O percentual financeiro não é exibido para evitar uma leitura enganosa.</p>}
    <div className="overflow-x-auto rounded-2xl ring-1 ring-black/[0.06]"><table className="w-full text-sm"><thead className="bg-muted/50 text-left text-[11px] uppercase tracking-wider text-muted-foreground"><tr>
      <th className={TH}>Hospital</th><th className={TH}>Identificador</th><th className={TH}>Paciente</th><th className={TH}>Procedimento</th><th className={TH}>Data</th><th className={TH}>Comp. cirurgia</th><th className={TH}>Comp. demonstrativo</th><th className={`${TH} text-right`}>Previsto</th><th className={`${TH} text-right`}>Autorizado</th><th className={`${TH} text-right`}>Diferença</th><th className={TH}>Situação</th><th className={TH}>Origem</th>
    </tr></thead><tbody className="divide-y divide-border">{linhas.map((linha) => {
      const documento = linha.demonstrativo_id ? estado.documentos.find((doc) => doc.demonstrativo_id === linha.demonstrativo_id && doc.tipo === 'demonstrativo') : null;
      return <tr key={linha.chave}><td className={TD}>{linha.hospital}</td><td className={TD}>{linha.identificador || '—'}</td><td className={`${TD} whitespace-nowrap font-medium`}>{linha.paciente}</td><td className={`${TD} min-w-48`}>{linha.procedimento}</td><td className={`${TD} whitespace-nowrap`}>{dataBr(linha.data)}</td><td className={TD}>{linha.competencia_cirurgia ? competenciaBr(linha.competencia_cirurgia) : '—'}</td><td className={TD}>{linha.competencia_demonstrativo ? competenciaBr(linha.competencia_demonstrativo) : '—'}</td><td className={`${TD} text-right`}>{brl(linha.previsto)}</td><td className={`${TD} text-right`}>{brl(linha.autorizado)}</td><td className={`${TD} text-right`}>{brl(linha.diferenca)}</td><td className={TD}>{linha.cirurgia_id && cirurgiasPorId.get(linha.cirurgia_id) ? <StatusDoMedico status={statusMedico(estado, hoje, cirurgiasPorId.get(linha.cirurgia_id))} /> : <Selo cor={COR[linha.situacao]}>{linha.situacao}</Selo>}</td><td className={TD}>{documento ? <a className="inline-flex items-center gap-1 text-medico underline" href={`/api/medico/documentos/${documento.id}`}><ExternalLink className="h-3.5 w-3.5" /> Documento</a> : '—'}</td></tr>;
    })}</tbody></table>{!linhas.length && <p className="p-6 text-center text-sm text-muted-foreground">Nenhum resultado para estes filtros.</p>}</div>
  </div>;
}
