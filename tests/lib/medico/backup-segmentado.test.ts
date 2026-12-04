import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { describe, expect, it, vi } from 'vitest';
import {
  gravarBackup,
  limparPastaBackup,
  recuperarBackup,
  LIMITE_PARTE,
  pastaBackup,
  type ObjetosBackup,
} from '@/lib/medico/backup-segmentado';

const id = {
  medico: '11111111-1111-4111-8111-111111111111',
  operacao: '22222222-2222-4222-8222-222222222222',
  tentativa: '33333333-3333-4333-8333-333333333333',
};
const outro = '44444444-4444-4444-8444-444444444444';
const MiB = 1024 * 1024;
const renovar = async () => {};
const chunks = async function* (dados: Buffer) {
  yield dados;
};

function storageEmMemoria(repetido?: number) {
  const objetos = new Map<string, Buffer>();
  const partes = new Map<string, number>();
  const storage: ObjetosBackup = {
    gravar: vi.fn(async (caminho, bytes) => {
      if (bytes.length > LIMITE_PARTE) throw new Error('limite do bucket');
      if (objetos.has(caminho) || partes.has(caminho)) throw new Error('duplicado');
      if (repetido !== undefined && caminho.endsWith('.bin')) partes.set(caminho, bytes.length);
      else objetos.set(caminho, Buffer.from(bytes));
    }),
    ler: vi.fn(async (caminho) => {
      const tamanho = partes.get(caminho);
      if (tamanho) return Buffer.alloc(tamanho, repetido);
      const valor = objetos.get(caminho);
      if (!valor) throw new Error('objeto ausente');
      return valor;
    }),
    listar: async (pasta, limite) =>
      [...objetos.keys(), ...partes.keys()]
        .filter((nome) => nome.startsWith(`${pasta}/`))
        .slice(0, limite)
        .map((nome) => nome.slice(pasta.length + 1)),
    remover: vi.fn(async (caminhos) => {
      for (const caminho of caminhos) {
        objetos.delete(caminho);
        partes.delete(caminho);
      }
    }),
  };
  return { storage, objetos, partes };
}

describe('backup segmentado', () => {
  it('reconstrói os registros e arquivos de um ZIP pequeno e rejeita outro médico', async () => {
    const { storage } = storageEmMemoria();
    const entrada = new JSZip();
    entrada.file('registros/medico_documentos.json', '[{"id":"documento-de-teste"}]');
    entrada.file('documentos/documento.pdf', Buffer.from([0, 1, 255, 3]));
    const bytes = await entrada.generateAsync({ type: 'nodebuffer' });
    const raiz = await gravarBackup(storage, id, chunks(bytes), renovar);
    const saida: Buffer[] = [];
    for await (const parte of recuperarBackup(storage, id, raiz)) saida.push(parte);
    const zip = await JSZip.loadAsync(Buffer.concat(saida), { checkCRC32: true });
    expect(await zip.file('registros/medico_documentos.json')?.async('string')).toBe(
      '[{"id":"documento-de-teste"}]',
    );
    expect(await zip.file('documentos/documento.pdf')?.async('nodebuffer')).toEqual(
      Buffer.from([0, 1, 255, 3]),
    );
    await expect(recuperarBackup(storage, { ...id, medico: outro }, raiz).next()).rejects.toThrow();
  });

  it.each([55, 257])(
    'grava e verifica %i MiB reais sem reunir as partes em memória',
    async (mib) => {
      const { storage, partes } = storageEmMemoria(23);
      const bloco = Buffer.alloc(MiB, 23);
      const origem = async function* () {
        for (let i = 0; i < mib; i++) yield bloco;
      };
      const raiz = await gravarBackup(storage, id, origem(), renovar);
      expect(partes.size).toBe(Math.ceil(mib / 40));
      expect([...partes.values()].every((tamanho) => tamanho <= LIMITE_PARTE)).toBe(true);
      let total = 0;
      const digest = createHash('sha256');
      for await (const parte of recuperarBackup(storage, id, raiz)) {
        total += parte.length;
        digest.update(parte);
      }
      expect(total).toBe(mib * MiB);
      const esperado = createHash('sha256');
      for (let i = 0; i < mib; i++) esperado.update(bloco);
      expect(digest.digest('hex')).toBe(esperado.digest('hex'));
    },
    15_000,
  );

  it('deixa upload interrompido sem manifesto e limpa também objetos órfãos', async () => {
    const { storage, objetos } = storageEmMemoria();
    const gravar = storage.gravar;
    storage.gravar = async (caminho, bytes, mime) => {
      if (caminho.endsWith('-parte-2.bin')) throw new Error('falha de upload');
      await gravar(caminho, bytes, mime);
    };
    await expect(gravarBackup(storage, id, chunks(Buffer.alloc(30)), renovar, 10)).rejects.toThrow(
      'falha de upload',
    );
    expect([...objetos.keys()]).toEqual([expect.stringMatching(/-parte-1\.bin$/)]);
    await limparPastaBackup(storage, id.medico, id.operacao);
    expect(objetos.size).toBe(0);
  });

  it('rejeita uma parte corrompida e limpa todos os objetos em lotes ao expirar', async () => {
    const { storage, objetos } = storageEmMemoria();
    const raiz = await gravarBackup(storage, id, chunks(Buffer.alloc(260)), renovar, 2);
    const chaves = [...objetos.keys()];
    expect(chaves.filter((nome) => nome.includes('-pagina-'))).toHaveLength(2);
    objetos.set(chaves[0]!, Buffer.from([255, 255]));
    await expect(recuperarBackup(storage, id, raiz).next()).rejects.toThrow(
      'backup_parte_corrompida',
    );
    const vizinho = `${pastaBackup(outro, id.operacao)}/${id.tentativa}-parte-1.bin`;
    objetos.set(vizinho, Buffer.alloc(1));
    await limparPastaBackup(storage, id.medico, id.operacao);
    expect([...objetos.keys()]).toEqual([vizinho]);
    expect(storage.remover).toHaveBeenCalledTimes(2);
  });
});
