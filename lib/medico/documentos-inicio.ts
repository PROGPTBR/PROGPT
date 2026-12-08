import { createHash } from 'node:crypto';

import { getServerSupabase } from '@/lib/db/supabase';
import { BUCKET } from './documentos';
import { TIPOS_PARA_IMPORTAR_NO_INICIO, type DocumentosDoInicio } from './inicio';

async function todasAsPaginas<T>(buscar: (inicio: number, fim: number) => PromiseLike<{
  data: T[] | null;
  error: unknown;
}>) {
  const tamanho = 200;
  const linhas: T[] = [];
  for (let inicio = 0; ; inicio += tamanho) {
    const pagina = await buscar(inicio, inicio + tamanho - 1);
    if (pagina.error || !pagina.data) throw new Error('Não foi possível conferir os documentos iniciais.');
    linhas.push(...pagina.data);
    if (pagina.data.length < tamanho) return linhas;
  }
}

export async function consultarDocumentosDoInicio(userId: string): Promise<DocumentosDoInicio> {
  const db = getServerSupabase();
  const documentos = await todasAsPaginas((inicio, fim) => db.from('medico_documentos')
    .select('id, tipo, caminho, tamanho, demonstrativo_id').eq('user_id', userId)
    .in('tipo', TIPOS_PARA_IMPORTAR_NO_INICIO).order('id').range(inicio, fim));
  // Arquivos de e-mail e do importador ficam em inbound. Os anexos avulsos
  // são os originais que o médico pode processar pelo próprio cadastro.
  const pastaDono = `${userId}/`;
  const avulsos = documentos.filter((d) => !d.caminho.startsWith(`${pastaDono}inbound/`));
  const semVinculo = avulsos.filter((d) => !d.demonstrativo_id);
  if (!semVinculo.length) return { total: avulsos.length, pendentes: [] };

  const processadas = await todasAsPaginas((inicio, fim) => db.from('medico_entradas')
    .select('canal, origem_id, anexos_guardados').eq('user_id', userId).in('canal', ['upload', 'email'])
    .not('tratado_em', 'is', null).order('id').range(inicio, fim));
  const hashesPorDocumento = new Map<string, string>();
  const emailsProcessados = new Set<string>();
  const documentosPorId = new Map(documentos.map((d) => [d.id, d]));
  for (const entrada of processadas) {
    for (const anexo of entrada.anexos_guardados ?? []) {
      const documento = documentosPorId.get(anexo.id);
      if (!documento) continue;
      const importado = documento.tipo === 'cirurgias' || !!documento.demonstrativo_id;
      if (entrada.canal === 'upload' && importado && /^sha256:[a-f0-9]{64}$/.test(entrada.origem_id)) {
        hashesPorDocumento.set(documento.id, entrada.origem_id.slice(7));
      }
      // O importador muda o tipo do anexo de e-mail de "outro" para
      // "cirurgias", ou vincula o demonstrativo. Só então há prova de importação.
      if (entrada.canal === 'email' && documento.caminho.startsWith(`${pastaDono}inbound/`)
        && importado) emailsProcessados.add(documento.id);
    }
  }
  const candidatos = semVinculo.filter((d) => !hashesPorDocumento.has(d.id));
  if (!candidatos.length) return { total: avulsos.length, pendentes: [] };

  if (emailsProcessados.size) {
    const originais = await todasAsPaginas((inicio, fim) => db.from('medico_originais_upload')
      .select('documento_id, sha256').eq('user_id', userId).eq('estado', 'gravado').order('caminho').range(inicio, fim));
    for (const original of originais) {
      if (emailsProcessados.has(original.documento_id)) hashesPorDocumento.set(original.documento_id, original.sha256);
    }
  }

  const chave = (d: (typeof documentos)[number]) => `${d.tipo}:${d.tamanho}`;
  const confirmados = new Map<string, Set<string>>();
  for (const [id, hash] of hashesPorDocumento) {
    const documento = documentosPorId.get(id)!;
    const grupo = chave(documento);
    const hashes = confirmados.get(grupo) ?? new Set<string>();
    hashes.add(hash);
    confirmados.set(grupo, hashes);
  }

  const pendentes: string[] = [];
  for (const documento of candidatos) {
    const hashes = confirmados.get(chave(documento));
    if (hashes && documento.caminho.startsWith(pastaDono)) {
      const { data: original } = await db.storage.from(BUCKET).download(documento.caminho);
      if (original && hashes.has(createHash('sha256').update(Buffer.from(await original.arrayBuffer())).digest('hex'))) continue;
    }
    pendentes.push(documento.id);
  }
  return { total: avulsos.length, pendentes };
}
