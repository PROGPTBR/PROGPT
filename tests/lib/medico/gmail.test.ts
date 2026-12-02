import { describe, expect, it } from 'vitest';

import { ehConfirmacaoDoGmail, filtroDosHospitais, lerConfirmacaoGmail } from '@/lib/medico/gmail';

describe('confirmação de encaminhamento do Gmail', () => {
  it('reconhece o remetente do Gmail', () => {
    expect(ehConfirmacaoDoGmail('Gmail Team <forwarding-noreply@google.com>')).toBe(true);
    expect(ehConfirmacaoDoGmail('relacionamento.medico@hospitalitaipu.com.br')).toBe(false);
  });

  it('lê o código e o link do e-mail em português', () => {
    const texto =
      'ekbcamara@gmail.com solicitou o encaminhamento automático de e-mails para seu endereço.\nCódigo de confirmação: 482913057\nPara permitir, clique no link: https://mail-settings.google.com/mail/vf-%5BANGjdJ8%5D-abc123 \nObrigado';
    expect(lerConfirmacaoGmail(texto)).toEqual({ codigo: '482913057', link: 'https://mail-settings.google.com/mail/vf-%5BANGjdJ8%5D-abc123' });
  });

  it('lê o código em inglês e devolve nulo quando não há', () => {
    expect(lerConfirmacaoGmail('Confirmation code: 123456789').codigo).toBe('123456789');
    expect(lerConfirmacaoGmail('nada aqui')).toEqual({ codigo: null, link: null });
  });

  it('monta o filtro só com os e-mails dos hospitais, sem repetir', () => {
    expect(filtroDosHospitais(['A@hosp.com.br', '', 'a@hosp.com.br', 'b@outro.com'])).toBe('a@hosp.com.br OR b@outro.com');
    expect(filtroDosHospitais([''])).toBe('');
  });
});
