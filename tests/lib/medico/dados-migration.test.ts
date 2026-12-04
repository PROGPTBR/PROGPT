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
    expect(sql).toContain('lock table public.medico_cirurgias');
    expect(sql).toContain('iniciar_reinicializacao_area_medica');
    expect(sql).toContain(
      'grant execute on function public.reiniciar_dados_area_medica(uuid, uuid, uuid) to service_role',
    );
    expect(sql).toContain(
      'revoke execute on function public.reiniciar_dados_area_medica(uuid, uuid, uuid) from public, anon, authenticated',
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
    expect(sql).toContain('classificar_entrada_durante_reinicializacao');
    expect(sql).toContain('reinicializacao_id is distinct from p_operacao_id');
    expect(sql).toContain('medico_entrada_descartes');
  });

  it('bloqueia jobs e webhooks antigos de recriar registros', () => {
    expect(sql).toContain('bloquear_escrita_durante_reinicializacao');
    for (const tabela of [
      'medico_cirurgias',
      'medico_demonstrativos',
      'medico_movimentos',
      'medico_documentos',
    ])
      expect(sql).toContain(`'${tabela}'`);
    expect(sql).toContain("raise exception 'reinicializacao_em_andamento'");
    expect(sql).toContain('bloquear_automacao_obsoleta');
    expect(sql).toContain('bloquear_config_automacao_durante_reinicializacao');
    expect(sql).toContain('medico_movimento_descartes');
    expect(sql).toContain('geracao = geracao + 1');
  });

  it('permite que o trigger veja a operação sem expor a tabela pela RLS', () => {
    expect(sql).toMatch(
      /function public\.bloquear_escrita_durante_reinicializacao\(\)[\s\S]*security definer[\s\S]*set search_path = ''/,
    );
    expect(sql).toContain(
      'revoke execute on function public.bloquear_escrita_durante_reinicializacao() from public, anon, authenticated',
    );
    expect(sql).not.toContain('create policy medico_reinicializacoes');
  });

  it('restaura o estado anterior e só agenda novamente quando estava ativa', () => {
    expect(sql).toContain("case when v_estado = 'ativa' then now() + interval '1 hour' else null end");
    expect(sql).toContain('finalizar_reinicializacao_area_medica');
    expect(sql).toContain('falhar_reinicializacao_area_medica');
  });

  it('mantém o bucket privado e limita o tamanho do backup', () => {
    expect(sql).toContain("values ('medico-backups', 'medico-backups', false, 41943040");
    expect(sql).toContain('as restrictive');
    expect(sql).toContain('v_operacao.backup_verificado_em is null');
    expect(sql).toContain('allowed_mime_types');
    expect(sql).toContain('medico_reinicializacoes_backup_expira_idx');
  });
});
