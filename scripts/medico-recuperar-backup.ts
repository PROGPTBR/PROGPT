import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { link, unlink } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import { recuperarPacoteDeDados } from '@/lib/medico/dados';

async function main() {
  const [medico, operacao, destino] = z
    .tuple([z.string().uuid(), z.string().uuid(), z.string().min(1)])
    .parse(process.argv.slice(2));
  const parcial = `${destino}.${randomUUID()}.partial`;
  try {
    await pipeline(
      recuperarPacoteDeDados(medico, operacao),
      createWriteStream(parcial, { flags: 'wx', mode: 0o600 }),
    );
    // Publica o arquivo somente após verificar o manifesto e todas as partes.
    // Um destino existente é preservado.
    await link(parcial, destino);
    console.log('Backup verificado e reconstruído.');
  } finally {
    await unlink(parcial).catch((erro: NodeJS.ErrnoException) => {
      if (erro.code !== 'ENOENT') throw erro;
    });
  }
}

void main().catch((erro: unknown) => {
  console.error(
    'Falha na recuperação:',
    erro instanceof Error ? erro.message : 'erro desconhecido',
  );
  process.exitCode = 1;
});
