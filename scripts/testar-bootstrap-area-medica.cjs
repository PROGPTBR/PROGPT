const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createClient } = require('@supabase/supabase-js');

// Único destino permitido. Use as chaves da stack local descartável.
const url = 'http://127.0.0.1:54321';
const publica = process.env.HML_TEST_ANON_KEY;
const interna = process.env.MEDICO_TEST_LOCAL_SERVICE_ROLE;
assert(publica && interna, 'Forneça somente as chaves da stack local.');
const opcoes = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
const anon = createClient(url, publica, opcoes);
const admin = createClient(url, interna, opcoes);
const usuarios = [];
const objetos = [];

function ok({ data, error }) {
  if (error) throw error;
  return data;
}

async function criarUsuario() {
  const email = `bootstrap-${randomUUID()}@example.test`;
  const password = `T3ste!${randomUUID()}`;
  const { user } = ok(await admin.auth.admin.createUser({ email, password, email_confirm: true }));
  usuarios.push(user.id);
  const client = createClient(url, publica, opcoes);
  const sessao = ok(await client.auth.signInWithPassword({ email, password }));
  assert.equal(sessao.user.id, user.id);
  return { id: user.id, client };
}

async function testar() {
  for (const tabela of ['plans', 'product_updates']) {
    assert(Array.isArray(ok(await anon.from(tabela).select('id').limit(1))));
  }
  assert(Array.isArray(ok(await admin.rpc('match_chunks', {
    query_embedding: [1, ...Array(1023).fill(0)], match_count: 1,
  }))));
  assert((await anon.rpc('search_chunks_fts', { query_text: 'fictício', match_count: 1 })).error);

  const a = await criarUsuario();
  const b = await criarUsuario();
  const perfis = ok(await admin.from('profiles_with_email').select('id, org_id, super_admin').in('id', usuarios));
  assert.equal(perfis.length, 2);
  assert(perfis.every((perfil) => perfil.org_id && !perfil.super_admin));
  assert((await a.client.from('profiles_with_email').select('id')).error);
  assert((await a.client.from('profiles').update({ role: 'admin' }).eq('id', a.id)).error);
  assert((await a.client.from('profiles').update({ plan: 'pro' }).eq('id', a.id)).error);
  ok(await a.client.from('profiles').update({ full_name: 'Pessoa Fictícia' }).eq('id', a.id));
  assert.equal(ok(await a.client.from('profiles').select('full_name').eq('id', a.id).single()).full_name, 'Pessoa Fictícia');
  ok(await a.client.rpc('resolve_subscription_access'));

  ok(await admin.from('medico_hospitais').insert([
    { user_id: a.id, nome: 'Hospital Fictício A' },
    { user_id: b.id, nome: 'Hospital Fictício B' },
  ]));
  assert.deepEqual(ok(await a.client.from('medico_hospitais').select('nome')), [{ nome: 'Hospital Fictício A' }]);
  assert((await a.client.from('medico_outbox').select('id')).error);
  assert((await anon.from('medico_hospitais').select('id')).error);
  assert((await a.client.rpc('reservar_automacao_medica', {
    p_user_id: a.id, p_token: randomUUID(), p_agendada: false,
  })).error);
  ok(await admin.from('medico_automacao_config').insert({ user_id: a.id }));
  assert.equal(typeof ok(await admin.rpc('reservar_automacao_medica', {
    p_user_id: a.id, p_token: randomUUID(), p_agendada: false,
  })), 'number');

  const privado = `${a.id}/bootstrap.json`;
  const arquivo = Buffer.from('{"teste":true}');
  ok(await admin.storage.from('medico-backups').upload(privado, arquivo, { contentType: 'application/json' }));
  objetos.push(['medico-backups', privado]);
  assert.equal(await ok(await admin.storage.from('medico-backups').download(privado)).text(), arquivo.toString());
  assert((await b.client.storage.from('medico-backups').download(privado)).error);
  assert((await anon.storage.from('medico-backups').download(privado)).error);
  const planilha = `${a.id}/bootstrap.txt`;
  ok(await a.client.storage.from('spend-uploads').upload(planilha, arquivo, { contentType: 'text/plain' }));
  objetos.push(['spend-uploads', planilha]);
  assert((await b.client.storage.from('spend-uploads').download(planilha)).error);
}

(async () => {
  try {
    await testar();
    console.log('OK: Auth, perfis, Data API, RAG, isolamento médico, RPC e Storage privado.');
  } finally {
    for (const [bucket, objeto] of objetos) ok(await admin.storage.from(bucket).remove([objeto]));
    for (const usuario of usuarios) ok(await admin.auth.admin.deleteUser(usuario));
  }
})().catch((error) => {
  console.error('Falha do bootstrap local:', error.message);
  process.exitCode = 1;
});
