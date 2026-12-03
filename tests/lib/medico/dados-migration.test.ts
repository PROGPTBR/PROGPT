import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(
  resolve('supabase/migrations/20261203202758_area_medica_gerenciamento_dados.sql'),
  'utf8',
).toLowerCase();

describe('migration de reinicialização da Área Médica', () => {
  it('serializa por médico, restringe a RPC e nunca usa truncate', () => {
    expect(sql).toContain('pg_advisory_xact_lock');
    expect(sql).toContain(
      'grant execute on function reiniciar_dados_area_medica(uuid, uuid) to service_role',
    );
    expect(sql).toContain(
      'revoke execute on function reiniciar_dados_area_medica(uuid, uuid) from public, anon, authenticated',
    );
    expect(sql).not.toContain('truncate ');
  });

  it('remove somente tabelas operacionais com filtro de proprietário', () => {
    for (const tabela of [
      'medico_cirurgias',
      'medico_demonstrativos',
      'medico_movimentos',
      'medico_documentos',
      'medico_entradas',
      'medico_automacao_execucoes',
      'medico_automacao_atividades',
    ]) {
      expect(sql).toMatch(
        new RegExp(`delete from public\\.${tabela}[\\s\\S]{0,100}user_id = p_user_id`),
      );
    }
  });

  it('preserva hospitais, integrações, banco, indicações e configuração da automação', () => {
    for (const tabela of [
      'medico_hospitais',
      'medico_banco',
      'medico_indicacoes',
      'medico_automacao_config',
    ]) {
      expect(sql).not.toContain(`delete from public.${tabela}`);
    }
    expect(sql).toContain("set estado = 'pausada'");
  });

  it('preserva entradas recebidas durante a operação', () => {
    expect(sql).toContain('preservar_reinicializacao = false');
    expect(sql).toContain('preservar_reinicializacao = true');
  });

  it('bloqueia jobs e webhooks antigos de recriar registros', () => {
    expect(sql).toContain('bloquear_escrita_durante_reinicializacao');
    expect(sql).toContain(
      "['medico_cirurgias', 'medico_demonstrativos', 'medico_movimentos', 'medico_documentos']",
    );
    expect(sql).toContain("raise exception 'reinicializacao_em_andamento'");
  });
});
