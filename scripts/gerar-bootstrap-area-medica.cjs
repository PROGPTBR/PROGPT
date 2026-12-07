const { createHash } = require('node:crypto');
const { readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');

// Emite SQL para psql. Este script não lê credenciais nem abre conexões.
const root = join(__dirname, '..', 'supabase');
const pasta = join(root, 'migrations');
const controle = join(root, 'bootstrap-area-medica');
const sha256Historico = '9580f9dedc31d5f49e0664eec9adaa8fb2d955ea56dd7358756cea9f87dd20a0';
const arquivos = readdirSync(pasta).filter((nome) => nome.endsWith('.sql')).sort();
const lerSql = (p) => readFileSync(p, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
const hash = (sql) => createHash('sha256').update(sql, 'utf8').digest('hex');

if (arquivos.length !== 91 || arquivos.some((nome) => !/^\d{14}_[a-z0-9_]+\.sql$/.test(nome))) {
  throw new Error('O conjunto histórico mudou. Revise o plano de bootstrap antes de prosseguir.');
}

const entrada = arquivos.map((nome) => {
  const original = lerSql(join(pasta, nome));
  let sql = original;
  if (nome === '00000000000002_rag_rpc.sql') {
    const path = /^set search_path = public$/gm;
    if ([...original.matchAll(path)].length !== 2) throw new Error('Revise a compatibilidade das RPCs de busca.');
    sql = original.replace(path, 'set search_path = public, extensions, pg_temp');
  }
  return { nome, original, sql };
});
if (hash(entrada.map(({ nome, original }) => `${nome}:${hash(original)}`).join('\n')) !== sha256Historico) {
  throw new Error('As migrations não correspondem ao histórico auditado do candidato 55f768c.');
}
for (const nome of ['permissoes.sql', 'verificar.sql']) {
  const sql = lerSql(join(controle, nome));
  entrada.push({ nome, original: sql, sql });
}

const plano = entrada.map(({ nome, original, sql }, posicao) => [
  `\\echo ${posicao + 1} ${nome}`,
  sql,
  `insert into bootstrap_area_medica.arquivos (ordem, nome, sha256_fonte, sha256_executado)
values (${posicao + 1}, '${nome}', '${hash(original)}', '${hash(sql)}');`,
].join('\n'));

process.stdout.write([
  lerSql(join(controle, 'preflight.sql')),
  ...plano,
  "notify pgrst, 'reload schema';",
  'commit;',
  '',
].join('\n'));
