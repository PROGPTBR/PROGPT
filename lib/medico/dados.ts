import { randomUUID } from 'crypto';
import JSZip from 'jszip';

import { getServerSupabase } from '@/lib/db/supabase';
import { BUCKET as DOCUMENTOS_BUCKET } from './documentos';

export const BACKUPS_BUCKET = 'medico-backups';
export const RETENCAO_BACKUP_DIAS = 30;

export type ResumoDadosMedico = {
  procedimentos: number;
  demonstrativos: number;
  notas_fiscais: number;
  documentos: number;
  registros_financeiros: number;
  entradas_pendentes: number;
};

export type ResultadoReinicializacao = {
  operacao_id: string;
  contagens: Record<string, number>;
};

type Operacao = {
  id: string;
  user_id: string;
  status: 'preparando' | 'backup_concluido' | 'limpando_arquivos' | 'concluida' | 'falhou';
  automacao_estado_anterior: 'inativa' | 'ativa' | 'pausada';
  backup_caminho: string | null;
  arquivos: unknown;
  contagens: unknown;
  updated_at: string;
};

const TABELAS_EXPORTADAS = [
  'medico_config',
  'medico_hospitais',
  'medico_cirurgias',
  'medico_demonstrativos',
  'medico_entradas',
  'medico_banco',
  'medico_movimentos',
  'medico_documentos',
  'medico_indicacoes',
  'medico_automacao_config',
  'medico_automacao_execucoes',
  'medico_automacao_atividades',
] as const;

function numeroDaContagem(value: number | null): number {
  return value ?? 0;
}

export async function resumoDosDados(userId: string): Promise<ResumoDadosMedico> {
  const db = getServerSupabase();
  const [procedimentos, demonstrativos, notas, documentos, movimentos, entradas] =
    await Promise.all([
      db
        .from('medico_cirurgias')
        .select('id', { head: true, count: 'exact' })
        .eq('user_id', userId),
      db
        .from('medico_demonstrativos')
        .select('id', { head: true, count: 'exact' })
        .eq('user_id', userId),
      db
        .from('medico_documentos')
        .select('id', { head: true, count: 'exact' })
        .eq('user_id', userId)
        .eq('tipo', 'nota'),
      db
        .from('medico_documentos')
        .select('id', { head: true, count: 'exact' })
        .eq('user_id', userId),
      db
        .from('medico_movimentos')
        .select('id', { head: true, count: 'exact' })
        .eq('user_id', userId),
      db
        .from('medico_entradas')
        .select('id', { head: true, count: 'exact' })
        .eq('user_id', userId)
        .is('tratado_em', null),
    ]);
  for (const result of [procedimentos, demonstrativos, notas, documentos, movimentos, entradas]) {
    if (result.error) throw new Error(`[medico/dados] resumo falhou: ${result.error.code}`);
  }
  return {
    procedimentos: numeroDaContagem(procedimentos.count),
    demonstrativos: numeroDaContagem(demonstrativos.count),
    notas_fiscais: numeroDaContagem(notas.count),
    documentos: numeroDaContagem(documentos.count),
    registros_financeiros: numeroDaContagem(movimentos.count),
    entradas_pendentes: numeroDaContagem(entradas.count),
  };
}

const nomeSeguro = (nome: string) =>
  nome
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .slice(-100) || 'arquivo';

/** ZIP privado com JSON por tabela e os documentos do próprio médico. */
export async function criarPacoteDeDados(
  userId: string,
): Promise<{ arquivo: Buffer; caminhos: string[] }> {
  const db = getServerSupabase();
  const zip = new JSZip();
  const resultados = await Promise.all(
    TABELAS_EXPORTADAS.map(async (tabela) => {
      const consulta =
        tabela === 'medico_banco'
          ? db
              .from(tabela)
              .select('user_id, banco, cnpj, renovado_em, conectado_em, erro')
              .eq('user_id', userId)
          : db.from(tabela).select('*').eq('user_id', userId);
      const { data, error } = await consulta;
      if (error) throw new Error(`[medico/dados] exportação de ${tabela} falhou: ${error.code}`);
      return [tabela, data ?? []] as const;
    }),
  );
  for (const [tabela, dados] of resultados)
    zip.file(`registros/${tabela}.json`, JSON.stringify(dados, null, 2));

  const { data: documentos, error } = await db
    .from('medico_documentos')
    .select('id, nome, caminho')
    .eq('user_id', userId)
    .order('created_at');
  if (error) throw new Error(`[medico/dados] caminhos dos documentos falharam: ${error.code}`);
  const caminhos = (documentos ?? []).map((d) => d.caminho as string);
  for (const documento of documentos ?? []) {
    const download = await db.storage.from(DOCUMENTOS_BUCKET).download(documento.caminho as string);
    if (download.error || !download.data)
      throw new Error(
        `[medico/dados] backup de documento falhou: ${download.error?.message ?? 'sem_conteudo'}`,
      );
    zip.file(
      `documentos/${documento.id}-${nomeSeguro(documento.nome as string)}`,
      Buffer.from(await download.data.arrayBuffer()),
    );
  }
  zip.file(
    'manifesto.json',
    JSON.stringify(
      { versao: 1, gerado_em: new Date().toISOString(), documentos: caminhos.length },
      null,
      2,
    ),
  );
  return {
    arquivo: await zip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
    }),
    caminhos,
  };
}

async function carregarOperacao(userId: string, operacaoId: string): Promise<Operacao | null> {
  const { data, error } = await getServerSupabase()
    .from('medico_reinicializacoes')
    .select('*')
    .eq('user_id', userId)
    .eq('id', operacaoId)
    .maybeSingle();
  if (error) throw new Error(`[medico/dados] operação falhou: ${error.code}`);
  return data as Operacao | null;
}

async function prepararOperacao(userId: string, operacaoId: string): Promise<Operacao> {
  const existente = await carregarOperacao(userId, operacaoId);
  if (existente) return existente;
  const db = getServerSupabase();
  const { data: automacao } = await db
    .from('medico_automacao_config')
    .select('estado')
    .eq('user_id', userId)
    .maybeSingle();
  const { data, error } = await db
    .from('medico_reinicializacoes')
    .insert({
      id: operacaoId,
      user_id: userId,
      automacao_estado_anterior: automacao?.estado ?? 'inativa',
    })
    .select('*')
    .single();
  if (error) {
    if (error.code === '23505') {
      const { data: ativa } = await db
        .from('medico_reinicializacoes')
        .select('*')
        .eq('user_id', userId)
        .in('status', ['preparando', 'backup_concluido', 'limpando_arquivos'])
        .limit(1)
        .maybeSingle();
      // Uma operação abandonada pode ser retomada por outro request depois
      // de dois minutos. Requisições concorrentes imediatas recebem conflito.
      if (ativa && Date.now() - new Date(ativa.updated_at as string).getTime() > 120_000)
        return ativa as Operacao;
      throw new Error('reinicializacao_em_andamento');
    }
    throw new Error(`[medico/dados] iniciar operação falhou: ${error.code}`);
  }
  return data as Operacao;
}

function listaDeArquivos(valor: unknown): string[] {
  return Array.isArray(valor) ? valor.filter((x): x is string => typeof x === 'string') : [];
}

function mapaDeContagens(valor: unknown): Record<string, number> {
  if (!valor || typeof valor !== 'object' || Array.isArray(valor)) return {};
  return Object.fromEntries(
    Object.entries(valor).filter(([, v]) => typeof v === 'number'),
  ) as Record<string, number>;
}

export async function reiniciarDados(
  userId: string,
  operacaoId: string,
): Promise<ResultadoReinicializacao> {
  const db = getServerSupabase();
  let operacao = await prepararOperacao(userId, operacaoId);
  if (operacao.status === 'concluida')
    return { operacao_id: operacao.id, contagens: mapaDeContagens(operacao.contagens) };
  if (operacao.status === 'falhou') throw new Error('reinicializacao_falhou');

  if (operacao.status === 'preparando') {
    try {
      const pacote = await criarPacoteDeDados(userId);
      const caminho = `${userId}/${operacao.id}.zip`;
      const upload = await db.storage
        .from(BACKUPS_BUCKET)
        .upload(caminho, pacote.arquivo, { contentType: 'application/zip', upsert: false });
      if (upload.error && !/already exists/i.test(upload.error.message))
        throw new Error(upload.error.message);
      const expira = new Date(Date.now() + RETENCAO_BACKUP_DIAS * 86_400_000).toISOString();
      const { error } = await db
        .from('medico_reinicializacoes')
        .update({
          status: 'backup_concluido',
          backup_caminho: caminho,
          backup_expira_em: expira,
          arquivos: pacote.caminhos,
          updated_at: new Date().toISOString(),
        })
        .eq('id', operacao.id)
        .eq('user_id', userId)
        .eq('status', 'preparando');
      if (error) throw new Error(error.code);
      operacao = (await carregarOperacao(userId, operacao.id))!;
    } catch (error) {
      await db
        .from('medico_reinicializacoes')
        .update({
          status: 'falhou',
          erro_codigo: 'backup_falhou',
          updated_at: new Date().toISOString(),
        })
        .eq('id', operacao.id)
        .eq('user_id', userId);
      throw error;
    }
  }

  if (operacao.status === 'backup_concluido') {
    const { error } = await db.rpc('reiniciar_dados_area_medica', {
      p_user_id: userId,
      p_operacao_id: operacao.id,
    });
    if (error) throw new Error(`[medico/dados] reinicialização relacional falhou: ${error.code}`);
    operacao = (await carregarOperacao(userId, operacao.id))!;
  }

  if (operacao.status === 'limpando_arquivos') {
    const arquivos = listaDeArquivos(operacao.arquivos);
    for (let i = 0; i < arquivos.length; i += 100) {
      const removidos = await db.storage.from(DOCUMENTOS_BUCKET).remove(arquivos.slice(i, i + 100));
      if (removidos.error) throw new Error('limpeza_storage_falhou');
    }
    const proxima =
      operacao.automacao_estado_anterior === 'ativa' ? new Date().toISOString() : null;
    await db
      .from('medico_automacao_config')
      .update({
        estado: operacao.automacao_estado_anterior,
        proxima_execucao_em: proxima,
        lock_token: null,
        lock_expira_em: null,
        updated_at: new Date().toISOString(),
      })
      .eq('user_id', userId);
    const { error } = await db
      .from('medico_reinicializacoes')
      .update({
        status: 'concluida',
        concluida_em: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', operacao.id)
      .eq('user_id', userId)
      .eq('status', 'limpando_arquivos');
    if (error) throw new Error(`[medico/dados] finalizar operação falhou: ${error.code}`);
    operacao = (await carregarOperacao(userId, operacao.id))!;
  }
  return { operacao_id: operacao.id, contagens: mapaDeContagens(operacao.contagens) };
}

/** Descarte seguro dos backups vencidos; chamada pelo agendador já existente. */
export async function limparBackupsExpirados(): Promise<number> {
  const db = getServerSupabase();
  const { data, error } = await db
    .from('medico_reinicializacoes')
    .select('id, backup_caminho')
    .not('backup_caminho', 'is', null)
    .lte('backup_expira_em', new Date().toISOString())
    .limit(100);
  if (error) throw new Error(`[medico/dados] listar backups vencidos falhou: ${error.code}`);
  let removidos = 0;
  for (const item of data ?? []) {
    const result = await db.storage.from(BACKUPS_BUCKET).remove([item.backup_caminho as string]);
    if (result.error) continue;
    await db
      .from('medico_reinicializacoes')
      .update({ backup_caminho: null, updated_at: new Date().toISOString() })
      .eq('id', item.id);
    removidos++;
  }
  return removidos;
}

export function novaOperacaoId(): string {
  return randomUUID();
}
