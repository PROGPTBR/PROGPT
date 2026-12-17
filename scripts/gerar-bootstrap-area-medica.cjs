const { createHash } = require('node:crypto');
const { readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');

// Emite SQL para psql. Este script não lê credenciais nem abre conexões.
const root = join(__dirname, '..', 'supabase');
const pasta = join(root, 'migrations');
const controle = join(root, 'bootstrap-area-medica');
const sha256Historico = '9580f9dedc31d5f49e0664eec9adaa8fb2d955ea56dd7358756cea9f87dd20a0';
const ultimaMigrationHistorica = '20261207203656_area_medica_proteger_despacho.sql';
const incrementaisAuditadas = new Map([
  ['20261217153000_area_medica_revisao_remetente.sql', 'ec3d9e67684ec41ab61c925abd17c96389232eeccd23f2c8de97a50a72a11381'],
  ['20261212165340_area_medica_cobrancas_conferidas.sql', 'c51c1bda8b34aadf095f2fc574aadd0d7b0ae77065340c4ed226f9ff74f7bbf2'],
  ['20261210175903_area_medica_edicao_cirurgias.sql', 'a7e66388b96be18ef5fa843f75ac65bc1151369788f7f93cc291528e6858aa0b'],
  ['20261210134834_area_medica_automacao_demonstrativos.sql', '2b85ea12c9dc3a5f27a9f6488baafece090c9a7041e4f9ef358105985d1246f8'],
  ['20261208194303_area_medica_cnpj_alfanumerico.sql', 'ce57b0699633d2055babdabd30c9d3d8534bfe7542d3c7649a52cdc11aa6d790'],
  ['20261209120000_area_medica_timestamp_pedido.sql', 'a80455eaae6afd76e3943214d8ab4672d6ab40b587f58d21cf4b9cc15a5470ab'],
  ['20261209183000_area_medica_evidencia_fiscal.sql', 'ee7bd5c611b723d06d64fa74f01f20bb198a100f1105d54f7a6d6637a57a0c41'],
  ['20261209183001_area_medica_agenda_cirurgias.sql', '5826b3cbbe59758d9f5046b38138e842dc5fb5423c86777b8482113904ce07c9'],
  ['20261209235711_area_medica_pagamentos_e_revisao_agenda.sql', '56b88ca0c78910fd3f6eab947d60c56a797a20c0bde05cc96c6c1626c1f0faa3'],
]);
const arquivos = readdirSync(pasta).filter((nome) => nome.endsWith('.sql')).sort();
const lerSql = (p) => readFileSync(p, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
const hash = (sql) => createHash('sha256').update(sql, 'utf8').digest('hex');

if (arquivos.some((nome) => !/^\d{14}_[a-z0-9_]+\.sql$/.test(nome))) {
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
const historico = entrada.filter(({ nome }) => nome <= ultimaMigrationHistorica);
if (hash(historico.map(({ nome, original }) => `${nome}:${hash(original)}`).join('\n')) !== sha256Historico) {
  throw new Error('As migrations não correspondem ao histórico auditado do candidato 55f768c.');
}
const incrementais = new Map(entrada.filter(({ nome }) => nome > ultimaMigrationHistorica)
  .map(({ nome, original }) => [nome, hash(original)]));
for (const nome of new Set([...incrementais.keys(), ...incrementaisAuditadas.keys()])) {
  if (incrementais.get(nome) !== incrementaisAuditadas.get(nome)) throw new Error(`Migration incremental diferente do plano: ${nome}`);
}
for (const nome of ['permissoes.sql', 'verificar.sql']) {
  const sql = lerSql(join(controle, nome));
  entrada.push({ nome, original: sql, sql });
}

const plano = entrada.map(({ nome, original, sql }, indice) => ({
  nome, sql, ordem: indice + 1, fonte: hash(original), executado: hash(sql),
}));
const tupla = ({ ordem, nome, fonte, executado }) => `(${ordem}, '${nome}', '${fonte}', '${executado}')`;
const executar = plano.map((item) => [
  `\\echo ${item.ordem} ${item.nome}`,
  item.sql,
  `insert into bootstrap_area_medica.arquivos (ordem, nome, sha256_fonte, sha256_executado)
values ${tupla(item)};`,
].join('\n'));

process.stdout.write([
  lerSql(join(controle, 'preflight.sql')),
  'insert into bootstrap_area_medica.plano (ordem, nome, sha256_fonte, sha256_executado) values',
  plano.filter(({ nome }) => nome !== 'verificar.sql').map(tupla).join(',\n') + ';',
  ...executar,
  "notify pgrst, 'reload schema';",
  'commit;',
  '',
].join('\n'));
