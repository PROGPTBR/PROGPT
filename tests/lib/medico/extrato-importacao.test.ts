import { describe, expect, it } from 'vitest';
import { lerExtratoPersistente } from '@/lib/medico/extrato-importacao';

const ofx = `<OFX><CURDEF>BRL<BANKID>208<ACCTID>123
<BANKTRANLIST><STMTTRN><DTPOSTED>20261120120000[-3:BRT]<FITID>original-1<TRNAMT>800.00<MEMO>CRÉDITO
</BANKTRANLIST></OFX>`;

describe('extratos com identidade persistente', () => {
  it('reutiliza a identidade do FITID na mesma conta e distingue contas diferentes', () => {
    const [linha] = lerExtratoPersistente(ofx, 'ofx');
    expect(linha).toMatchObject({ data: '2026-11-20', valor: 800, descricao: 'CRÉDITO' });
    expect(lerExtratoPersistente(ofx.replace('CRÉDITO', 'PIX'), 'ofx')[0]?.chave).toBe(linha!.chave);
    expect(lerExtratoPersistente(ofx.replace('ACCTID>123', 'ACCTID>456'), 'ofx')[0]?.chave).not.toBe(linha!.chave);
  });

  it('exige identificador, valida calendário e lê débitos e campos CSV entre aspas', () => {
    expect(() => lerExtratoPersistente(ofx.replace('<FITID>original-1', ''), 'ofx')).toThrow('FITID');
    const csv = 'conta;id;data;valor;descricao\nconta-a;tx1;2026-11-20;-9,00;"Tarifa; mensal"';
    expect(lerExtratoPersistente(csv, 'csv')[0]).toMatchObject({ valor: -9, descricao: 'Tarifa; mensal' });
    expect(() => lerExtratoPersistente(csv.replace('11-20', '11-31'), 'csv')).toThrow('data inválida');
  });
});
