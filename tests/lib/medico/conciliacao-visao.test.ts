import { describe, expect, it } from 'vitest';

import { indicadoresDaConciliacao, linhasDaConciliacao } from '@/lib/medico/conciliacao-visao';
import type { EstadoMedico } from '@/lib/medico/types';

const estado = {
  hospitais: [{ id: 'h1', nome: 'Hospital Fictício' }],
  cirurgias: [
    { id: 'c1', hospital_id: 'h1', data: '2026-11-03', competencia: '2026-11', paciente: 'Pessoa A', procedimento: 'Ato A', registro: 'A', valor: 2500, demonstrativo_id: 'd1' },
    { id: 'c2', hospital_id: 'h1', data: '2026-11-04', competencia: '2026-11', paciente: 'Pessoa B', procedimento: 'Ato B', registro: 'B', valor: 2000, demonstrativo_id: 'd1' },
    { id: 'c3', hospital_id: 'h1', data: '2026-11-05', competencia: '2026-11', paciente: 'Pessoa C', procedimento: 'Ato C', registro: 'C', valor: null, demonstrativo_id: null },
  ],
  demonstrativos: [{ id: 'd1', hospital_id: 'h1', referencia: '2026-11', cobertura_integral: true, recebido_em: '2026-12-02', valor_total: 4000, pago_em: null, itens: [
    { cirurgia_id: 'c1', data: '2026-11-03', paciente: 'Pessoa A', procedimento: 'Ato A', registro: 'A', convenio: '', valor: 2500 },
    { cirurgia_id: 'c2', data: '2026-11-04', paciente: 'Pessoa B', procedimento: 'Ato B', registro: 'B', convenio: '', valor: 1500 },
    { cirurgia_id: null, data: '2026-11-06', paciente: 'Pessoa D', procedimento: 'Ato D', registro: 'D', convenio: '', valor: 700 },
  ] }],
} as unknown as EstadoMedico;

describe('visão da conciliação', () => {
  it('distingue conciliação, autorização parcial, ausência e procedimento não cadastrado', () => {
    const linhas = linhasDaConciliacao(estado);
    expect(linhas.map((linha) => linha.situacao)).toEqual(expect.arrayContaining([
      'Conciliado', 'Autorização parcial', 'Não localizado no demonstrativo', 'Procedimento não cadastrado',
    ]));
    const resumo = indicadoresDaConciliacao(linhas);
    expect(resumo).toMatchObject({ realizadas: 3, conciliadas: 2, aguardando: 0, nao_localizadas: 1, divergencias: 1, previstoConhecido: false, percentual: null });
    expect(resumo.autorizado).toBe(4000);
  });
});
