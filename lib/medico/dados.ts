import { randomUUID } from 'crypto';
import { Readable } from 'node:stream';
import ZipStream from 'zip-stream';

import { getServerSupabase } from '@/lib/db/supabase';
import { BUCKET as DOCUMENTOS_BUCKET } from './documentos';
import {
  BACKUPS_BUCKET,
  gravarBackup,
  limparPastaBackup,
  recuperarBackup,
  LIMITE_PARTE,
  type ObjetosBackup,
} from './backup-segmentado';

const RETOMADA_APOS_MS = 30 * 60 * 1000;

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
  backup_caminho: string | null;
  backup_sha256: string | null;
  contagens: unknown;
};

const TABELAS_EXPORTADAS = [
  'medico_config',
  'medico_hospitais',
  'medico_cirurgias',
  'medico_demonstrativos',
  'medico_entradas',
  'medico_banco',
  'medico_movimentos',
  'medico_alocacoes',
  'medico_extratos_importados',
  'medico_outbox',
  'medico_documentos',
  'medico_indicacoes',
  'medico_automacao_config',
  'medico_automacao_execucoes',
  'medico_automacao_atividades',
] as const;

const TAMANHO_PAGINA = 100;

async function* selecionarRegistros(
  tabela: (typeof TABELAS_EXPORTADAS)[number],
  userId: string,
  operacaoId?: string,
  progresso?: () => Promise<void>,
  sinal?: AbortSignal,
): AsyncGenerator<Record<string, unknown>> {
  const db = getServerSupabase();
  const colunas =
    tabela === 'medico_banco' ? 'user_id, banco, cnpj, renovado_em, conectado_em, erro' : '*';
  const ordenarPor = ['medico_config', 'medico_banco', 'medico_automacao_config'].includes(tabela)
    ? 'user_id'
    : 'id';
  let cursor: string | undefined;
  for (;;) {
    if (progresso) await progresso();
    let consulta = db.from(tabela).select(colunas).eq('user_id', userId);
    if (tabela === 'medico_entradas' && operacaoId)
      consulta = consulta.or(`reinicializacao_id.is.null,reinicializacao_id.neq.${operacaoId}`);
    if (cursor) consulta = consulta.gt(ordenarPor, cursor);
    if (sinal) consulta = consulta.abortSignal(sinal);
    const { data, error } = await consulta.order(ordenarPor).limit(TAMANHO_PAGINA);
    if (error) throw new Error(`[medico/dados] exportação de ${tabela} falhou: ${error.code}`);
    const pagina = (data ?? []) as unknown as Record<string, unknown>[];
    if (!pagina.length) return;
    yield* pagina;
    cursor = String(pagina.at(-1)![ordenarPor]);
  }
}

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

/** ZIP64 em fluxo, com uma página de registros e um documento em trânsito. */
export function criarPacoteDeDados(
  userId: string,
  operacaoId?: string,
  progresso?: () => Promise<void>,
): Readable {
  const db = getServerSupabase();
  const zip = new ZipStream({ forceZip64: true, zlib: { level: 3 } });
  const interrupcao = new AbortController();
  zip.once('close', () => interrupcao.abort());
  const data = new Date();

  function adicionar(nome: string, origem: Readable | Buffer, store = false) {
    return new Promise<void>((resolve, reject) => {
      const cancelar = () => {
        if (origem instanceof Readable) origem.destroy();
        reject(new Error('zip_interrompido'));
      };
      if (zip.destroyed) return cancelar();
      if (origem instanceof Readable) origem.once('error', reject);
      zip.once('close', cancelar);
      zip.entry(origem, { name: nome, date: data, store }, (error) => {
        zip.off('close', cancelar);
        if (error) reject(error);
        else resolve();
      });
    });
  }

  async function produzir() {
    for (const tabela of TABELAS_EXPORTADAS) {
      async function* json() {
        yield '[';
        let separador = '';
        for await (const registro of selecionarRegistros(
          tabela,
          userId,
          operacaoId,
          progresso,
          interrupcao.signal,
        )) {
          yield separador + JSON.stringify(registro);
          separador = ',\n';
        }
        yield ']';
      }
      await adicionar(`registros/${tabela}.json`, Readable.from(json()));
    }
    let documentos = 0;
    for await (const doc of selecionarRegistros(
      'medico_documentos',
      userId,
      operacaoId,
      progresso,
      interrupcao.signal,
    )) {
      if (progresso) await progresso();
      const caminho = String(doc.caminho);
      if (!caminho.startsWith(`${userId}/`)) throw new Error('arquivo_fora_do_medico');
      const { data: arquivo, error } = await db.storage
        .from(DOCUMENTOS_BUCKET)
        .download(
          caminho,
          {},
          {
            signal: AbortSignal.any([interrupcao.signal, AbortSignal.timeout(120_000)]),
            cache: 'no-store',
          },
        )
        .asStream();
      if (error || !arquivo) throw new Error('documento_indisponivel_para_backup');
      const stream = Readable.fromWeb(arquivo as import('node:stream/web').ReadableStream);
      async function* validarTamanho() {
        let tamanho = 0;
        try {
          for await (const chunk of stream) {
            tamanho += chunk.length;
            yield chunk;
          }
          if (Number(doc.tamanho) > 0 && tamanho !== Number(doc.tamanho))
            throw new Error('tamanho_documento_divergente');
        } finally {
          stream.destroy();
        }
      }
      await adicionar(
        `documentos/${doc.id}-${nomeSeguro(String(doc.nome))}`,
        Readable.from(validarTamanho(), { objectMode: false }),
        true,
      );
      documentos++;
    }
    await adicionar(
      'manifesto.json',
      Buffer.from(
        JSON.stringify({
          versao: 1,
          gerado_em: data.toISOString(),
          documentos,
        }),
      ),
    );
    zip.finalize();
  }
  // Permite que o consumidor instale o tratamento de erro antes da produção.
  queueMicrotask(() => void produzir().catch((error) => zip.destroy(error)));
  return zip;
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
  const db = getServerSupabase();
  const { error } = await db.rpc('iniciar_reinicializacao_area_medica', {
    p_user_id: userId,
    p_operacao_id: operacaoId,
  });
  if (error) {
    if (error.code === '55000' || /reinicializacao_em_andamento/.test(error.message))
      throw new Error('reinicializacao_em_andamento');
    throw new Error(`[medico/dados] iniciar operação falhou: ${error.code}`);
  }
  const operacao = await carregarOperacao(userId, operacaoId);
  if (!operacao) throw new Error('[medico/dados] operação iniciada não encontrada');
  return operacao;
}

function mapaDeContagens(valor: unknown): Record<string, number> {
  if (!valor || typeof valor !== 'object' || Array.isArray(valor)) return {};
  return Object.fromEntries(Object.entries(valor).filter(([, v]) => typeof v === 'number'));
}

function objetosBackup(): ObjetosBackup {
  const bucket = getServerSupabase().storage.from(BACKUPS_BUCKET);
  return {
    async gravar(caminho, dados, contentType) {
      if (dados.length > LIMITE_PARTE) throw new Error('objeto_backup_acima_do_limite');
      const { error } = await bucket.upload(caminho, dados, { contentType, upsert: false });
      if (error) throw new Error('upload_backup_falhou', { cause: error });
    },
    async ler(caminho) {
      const { data, error } = await bucket.download(
        caminho,
        {},
        {
          cache: 'no-store',
          signal: AbortSignal.timeout(120_000),
        },
      );
      if (error || !data || data.size > LIMITE_PARTE) throw new Error('objeto_backup_indisponivel');
      return Buffer.from(await data.arrayBuffer());
    },
    async listar(pasta, limit) {
      const { data, error } = await bucket.list(pasta, {
        limit,
        sortBy: { column: 'name', order: 'asc' },
      });
      if (error) throw new Error('listagem_backup_falhou');
      return data.map((item) => item.name);
    },
    async remover(caminhos) {
      const { error } = await bucket.remove(caminhos);
      if (error) throw new Error('limpeza_backup_falhou');
    },
  };
}

function referenciaBackup(operacao: Operacao) {
  if (!operacao.backup_caminho || !operacao.backup_sha256) throw new Error('backup_nao_concluido');
  return { caminho: operacao.backup_caminho, sha256: operacao.backup_sha256 };
}

/** Recuperação administrativa. O consumidor deve validar o fluxo até o fim antes de usar o ZIP. */
export async function* recuperarPacoteDeDados(userId: string, operacaoId: string) {
  userId = userId.toLowerCase();
  operacaoId = operacaoId.toLowerCase();
  const operacao = await carregarOperacao(userId, operacaoId);
  if (!operacao || !['concluida', 'limpando_arquivos'].includes(operacao.status))
    throw new Error('backup_indisponivel');
  yield* recuperarBackup(
    objetosBackup(),
    { medico: userId, operacao: operacaoId },
    referenciaBackup(operacao),
  );
}

const ESTADOS_ATIVOS = ['preparando', 'backup_concluido', 'limpando_arquivos'];

export async function reiniciarDados(
  userId: string,
  operacaoId: string,
): Promise<ResultadoReinicializacao> {
  operacaoId = operacaoId.toLowerCase();
  const db = getServerSupabase();
  let operacao = await prepararOperacao(userId, operacaoId);
  if (operacao.status === 'concluida')
    return { operacao_id: operacao.id, contagens: mapaDeContagens(operacao.contagens) };
  if (operacao.status === 'falhou') throw new Error('reinicializacao_falhou');

  const token = randomUUID();
  const alvo = () => db.from('medico_reinicializacoes');
  const args = { p_user_id: userId, p_operacao_id: operacaoId, p_lease_token: token };
  const { data: adquirida, error } = await db.rpc('reservar_reinicializacao_area_medica', args);
  if (error) throw new Error('reserva_reinicializacao_falhou');
  if (!adquirida) throw new Error('reinicializacao_em_andamento');
  operacao = adquirida as Operacao;

  const identidade = { medico: userId, operacao: operacaoId };
  let renovadoEm = Date.now();
  let renovando: Promise<void> | undefined;
  async function renovar() {
    renovando ??= (async () => {
      const { data, error } = await db.rpc('renovar_lease_reinicializacao_area_medica', args);
      if (error || !data) throw new Error('lease_reinicializacao_perdido');
      renovadoEm = Date.now();
    })().finally(() => {
      renovando = undefined;
    });
    await renovando;
  }
  async function acompanharProgresso() {
    if (Date.now() - renovadoEm >= 60_000) await renovar();
  }
  try {
    if (operacao.status === 'preparando' || operacao.status === 'backup_concluido') {
      const storage = objetosBackup();
      let raiz;
      try {
        raiz =
          operacao.status === 'preparando'
            ? await gravarBackup(
                storage,
                { ...identidade, tentativa: token },
                criarPacoteDeDados(userId, operacaoId, acompanharProgresso),
                renovar,
              )
            : referenciaBackup(operacao);

        // Relê o Storage. Um upload bem-sucedido por si só não autoriza o reset.
        const verificacao = recuperarBackup(storage, identidade, raiz, renovar);
        while (!(await verificacao.next()).done) {
          // O gerador verifica tamanho, SHA-256 e ordem durante a leitura.
        }
      } catch (falha) {
        const resultado = await db.rpc('falhar_reinicializacao_area_medica', {
          ...args,
          p_erro_codigo: 'backup_falhou',
        });
        if (resultado.error)
          console.error('[medico/dados] não foi possível registrar falha do backup');
        throw falha;
      }

      if (operacao.status === 'preparando') {
        const { error, data } = await db.rpc('confirmar_backup_area_medica', {
          ...args,
          p_sha256: raiz.sha256,
        });
        if (error || !data) throw new Error('confirmacao_backup_falhou');
      }
      const { error } = await db.rpc('reiniciar_dados_area_medica', args);
      if (error) throw new Error(`[medico/dados] reinicialização relacional falhou: ${error.code}`);
    }

    for (;;) {
      await renovar();
      const { data, error } = await db
        .from('medico_reinicializacao_arquivos')
        .select('caminho')
        .eq('operacao_id', operacaoId)
        .order('caminho')
        .limit(100);
      if (error) throw new Error('consulta_limpeza_storage_falhou');
      const caminhos = data.map((item) => item.caminho as string);
      if (!caminhos.length) break;
      if (caminhos.some((caminho) => !caminho.startsWith(`${userId}/`)))
        throw new Error('arquivo_fora_do_medico');
      const removidos = await db.storage.from(DOCUMENTOS_BUCKET).remove(caminhos);
      if (removidos.error) throw new Error('limpeza_storage_falhou');
      await renovar();
      const baixados = await db
        .from('medico_reinicializacao_arquivos')
        .delete()
        .eq('operacao_id', operacaoId)
        .in('caminho', caminhos);
      if (baixados.error) throw new Error('registro_limpeza_storage_falhou');
    }
    const finalizacao = await db.rpc('finalizar_reinicializacao_area_medica', args);
    if (finalizacao.error)
      throw new Error(`[medico/dados] finalizar operação falhou: ${finalizacao.error.code}`);
    const final = await carregarOperacao(userId, operacaoId);
    if (final?.status !== 'concluida') throw new Error('reinicializacao_nao_concluida');
    return { operacao_id: final.id, contagens: mapaDeContagens(final.contagens) };
  } finally {
    // Condicional ao token para nunca liberar o lease de outro trabalhador.
    await alvo()
      .update({ lease_token: null, lease_expira_em: null })
      .eq('id', operacaoId)
      .eq('user_id', userId)
      .eq('lease_token', token);
  }
}

/** O prefixo inclui partes, páginas, manifesto e tentativas interrompidas. */
export async function limparBackupsExpirados(): Promise<number> {
  const db = getServerSupabase();
  const storage = objetosBackup();
  const { data, error } = await db
    .from('medico_reinicializacoes')
    .select('id, user_id, backup_expira_em')
    .in('status', ['concluida', 'falhou'])
    .lte('backup_expira_em', new Date().toISOString())
    .order('backup_expira_em')
    .limit(100);
  if (error) throw new Error(`[medico/dados] listar backups vencidos falhou: ${error.code}`);
  let removidos = 0;
  for (const item of data ?? []) {
    try {
      await limparPastaBackup(storage, item.user_id, item.id);
      const { error } = await db
        .from('medico_reinicializacoes')
        .update({
          backup_caminho: null,
          backup_sha256: null,
          backup_verificado_em: null,
          backup_expira_em: null,
        })
        .eq('id', item.id)
        .eq('user_id', item.user_id)
        .eq('backup_expira_em', item.backup_expira_em);
      if (!error) removidos++;
    } catch {
      console.error('[medico/dados] limpeza de backup vencido será repetida');
    }
  }
  return removidos;
}

/** Retoma operações abandonadas pelo processo anterior, sem assumir outro id. */
export async function retomarReinicializacoesPendentes(): Promise<number> {
  const limite = new Date(Date.now() - RETOMADA_APOS_MS).toISOString();
  const { data, error } = await getServerSupabase()
    .from('medico_reinicializacoes')
    .select('id, user_id')
    .in('status', ESTADOS_ATIVOS)
    .lt('updated_at', limite)
    .order('updated_at')
    .limit(5);
  if (error) throw new Error(`[medico/dados] listar retomadas falhou: ${error.code}`);
  let retomadas = 0;
  for (const item of data ?? []) {
    try {
      await reiniciarDados(item.user_id as string, item.id as string);
      retomadas++;
    } catch (error) {
      console.error(
        '[medico/dados] retomada falhou',
        error instanceof Error ? error.message : 'erro_desconhecido',
      );
    }
  }
  return retomadas;
}

export function novaOperacaoId(): string {
  return randomUUID();
}
