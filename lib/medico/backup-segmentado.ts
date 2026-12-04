import { createHash } from 'node:crypto';
import { z } from 'zod';

export const LIMITE_PARTE = 40 * 1024 * 1024;
const PARTES_POR_PAGINA = 128;
export const BACKUPS_BUCKET = 'medico-backups';
const UUID = z.string().uuid();
const SHA256 = z.string().regex(/^[a-f0-9]{64}$/);
const inteiro = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const Parte = z.object({ indice: inteiro, tamanho: inteiro.max(LIMITE_PARTE), sha256: SHA256 });
const Pagina = z.array(Parte).min(1).max(PARTES_POR_PAGINA);
const Manifesto = z.object({
  versao: z.literal(1),
  formato: z.literal('zip64'),
  medico: UUID,
  operacao: UUID,
  tentativa: UUID,
  criado_em: z.string().datetime(),
  partes: inteiro,
  paginas: inteiro,
  tamanho: inteiro,
  sha256: SHA256,
  paginas_sha256: SHA256,
});

type Identidade = { medico: string; operacao: string; tentativa: string };
export type ObjetosBackup = {
  gravar(caminho: string, dados: Buffer, mime: string): Promise<void>;
  ler(caminho: string): Promise<Buffer>;
  listar(pasta: string, limite: number): Promise<string[]>;
  remover(caminhos: string[]): Promise<void>;
};

const hash = (dados: Buffer) => createHash('sha256').update(dados).digest('hex');
export const pastaBackup = (medico: string, operacao: string) =>
  `${UUID.parse(medico)}/${UUID.parse(operacao)}`;
function caminhos(id: Identidade) {
  const prefixo = `${pastaBackup(id.medico, id.operacao)}/${UUID.parse(id.tentativa)}`;
  return {
    raiz: `${prefixo}-manifesto.json`,
    pagina: (n: number) => `${prefixo}-pagina-${n}.json`,
    parte: (n: number) => `${prefixo}-parte-${n}.bin`,
  };
}

export async function gravarBackup(
  storage: ObjetosBackup,
  id: Identidade,
  zip: AsyncIterable<Buffer>,
  renovar: () => Promise<void>,
  limite = LIMITE_PARTE,
): Promise<{ caminho: string; sha256: string }> {
  if (!Number.isSafeInteger(limite) || limite < 1 || limite > LIMITE_PARTE)
    throw new Error('limite_parte_invalido');
  const nomes = caminhos(id);
  const digest = createHash('sha256');
  const digestPaginas = createHash('sha256');
  let partes = 0;
  let paginas = 0;
  let tamanho = 0;
  let descritores: z.infer<typeof Parte>[] = [];

  async function gravarPagina() {
    const json = Buffer.from(JSON.stringify(descritores));
    // Os hashes têm tamanho fixo, preservando a fronteira entre páginas.
    digestPaginas.update(hash(json));
    await storage.gravar(nomes.pagina(++paginas), json, 'application/json');
    descritores = [];
  }

  async function gravarParte(bytes: Buffer) {
    await renovar();
    digest.update(bytes);
    tamanho += bytes.length;
    descritores.push({ indice: ++partes, tamanho: bytes.length, sha256: hash(bytes) });
    await storage.gravar(nomes.parte(partes), bytes, 'application/octet-stream');
    if (descritores.length === PARTES_POR_PAGINA) await gravarPagina();
  }

  let bloco = Buffer.allocUnsafe(limite);
  let usado = 0;
  for await (const trecho of zip) {
    let posicao = 0;
    while (posicao < trecho.length) {
      const copiar = Math.min(limite - usado, trecho.length - posicao);
      trecho.copy(bloco, usado, posicao, posicao + copiar);
      usado += copiar;
      posicao += copiar;
      if (usado === limite) {
        await gravarParte(bloco);
        bloco = Buffer.allocUnsafe(limite);
        usado = 0;
      }
    }
  }
  if (usado) await gravarParte(bloco.subarray(0, usado));
  if (descritores.length) await gravarPagina();
  const manifesto = Manifesto.parse({
    ...id,
    versao: 1,
    formato: 'zip64',
    criado_em: new Date().toISOString(),
    partes,
    paginas,
    tamanho,
    sha256: digest.digest('hex'),
    paginas_sha256: digestPaginas.digest('hex'),
  });
  const json = Buffer.from(JSON.stringify(manifesto));
  await renovar();
  await storage.gravar(nomes.raiz, json, 'application/json');
  return { caminho: nomes.raiz, sha256: hash(json) };
}

/** Valida cada objeto e a sequência completa. O consumidor deve ler até o fim. */
export async function* recuperarBackup(
  storage: ObjetosBackup,
  id: Omit<Identidade, 'tentativa'>,
  raiz: { caminho: string; sha256: string },
  renovar: () => Promise<void> = async () => {},
): AsyncGenerator<Buffer> {
  const pasta = pastaBackup(id.medico, id.operacao);
  const nome = raiz.caminho.slice(pasta.length + 1);
  const tentativa = UUID.parse(nome.replace(/-manifesto\.json$/, ''));
  const nomes = caminhos({ ...id, tentativa });
  if (raiz.caminho !== nomes.raiz) throw new Error('backup_identidade_invalida');
  const json = await storage.ler(nomes.raiz);
  if (hash(json) !== raiz.sha256) throw new Error('backup_manifesto_corrompido');
  const m = Manifesto.parse(JSON.parse(json.toString('utf8')));
  if (
    m.medico !== id.medico ||
    m.operacao !== id.operacao ||
    m.tentativa !== tentativa ||
    m.paginas !== Math.ceil(m.partes / PARTES_POR_PAGINA)
  )
    throw new Error('backup_identidade_invalida');

  const digest = createHash('sha256');
  const digestPaginas = createHash('sha256');
  let indice = 0;
  let tamanho = 0;
  for (let pagina = 1; pagina <= m.paginas; pagina++) {
    const dados = await storage.ler(nomes.pagina(pagina));
    digestPaginas.update(hash(dados));
    for (const parte of Pagina.parse(JSON.parse(dados.toString('utf8')))) {
      await renovar();
      if (parte.indice !== ++indice || indice > m.partes) throw new Error('backup_ordem_invalida');
      const bytes = await storage.ler(nomes.parte(indice));
      if (bytes.length !== parte.tamanho || hash(bytes) !== parte.sha256)
        throw new Error('backup_parte_corrompida');
      tamanho += bytes.length;
      digest.update(bytes);
      yield bytes;
    }
  }
  if (
    indice !== m.partes ||
    tamanho !== m.tamanho ||
    digest.digest('hex') !== m.sha256 ||
    digestPaginas.digest('hex') !== m.paginas_sha256
  )
    throw new Error('backup_integridade_invalida');
}

export async function limparPastaBackup(storage: ObjetosBackup, medico: string, operacao: string) {
  const pasta = pastaBackup(medico, operacao);
  for (;;) {
    const objetos = await storage.listar(pasta, 100);
    if (!objetos.length) return;
    await storage.remover(
      objetos.map((nome) => {
        if (!/^[a-f0-9-]+-(?:manifesto\.json|pagina-\d+\.json|parte-\d+\.bin)$/i.test(nome))
          throw new Error('objeto_backup_inesperado');
        return `${pasta}/${nome}`;
      }),
    );
  }
}
