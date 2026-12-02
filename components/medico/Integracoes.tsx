'use client';

import { useCallback, useEffect, useState } from 'react';
import { BellRing, Copy, Mail, MessageCircle } from 'lucide-react';
import { toast } from 'sonner';

import { Botao, CAMPO, CARTAO, chamar, ROTULO, Selo, type PropsDaAba, Info } from './ui';

// Integrações da Área Médica (sub-projeto 101): WhatsApp, e-mail e avisos fora
// da tela. O banco tem aba própria (Banco.tsx).

type Conexao = { estado: 'open' | 'connecting' | 'close'; grupos: { jid: string; nome: string }[]; configurado: boolean };

/** Conecta um WhatsApp por QR code e mostra o estado. `alvo=avisos` é o número da 2B Supply. */
export function ConexaoWhatsapp({ alvo, aoConectar }: { alvo: 'medico' | 'avisos'; aoConectar?: () => void }) {
  const [estado, setEstado] = useState<Conexao['estado'] | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  const consultar = useCallback(async () => {
    const r = await chamar<Conexao>('GET', `/whatsapp?alvo=${alvo}`);
    if (!r.ok) return;
    setEstado(r.dados.estado);
    if (r.dados.estado === 'open') {
      setQr((antes) => {
        if (antes) aoConectar?.();
        return null;
      });
    }
  }, [alvo, aoConectar]);

  useEffect(() => {
    void consultar();
  }, [consultar]);

  // Com o QR na tela, confere a cada 3 s se o celular já leu.
  useEffect(() => {
    if (!qr) return;
    const t = setInterval(() => void consultar(), 3000);
    return () => clearInterval(t);
  }, [qr, consultar]);

  async function acao(nome: 'conectar' | 'desconectar') {
    if (nome === 'desconectar' && !window.confirm('Desconectar este WhatsApp?')) return;
    setOcupado(true);
    const r = await chamar<{ qr?: string | null }>('POST', '/whatsapp', { acao: nome, alvo });
    setOcupado(false);
    if (!r.ok) return void toast.error(r.mensagem);
    if (nome === 'conectar') setQr(r.dados.qr ?? null);
    else setQr(null);
    await consultar();
    if (nome === 'desconectar') aoConectar?.();
  }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        {estado === null ? <Selo>Verificando</Selo> : estado === 'open' ? <Selo cor="verde">Conectado</Selo> : <Selo cor="amarelo">Não conectado</Selo>}
        {estado === 'open' ? (
          <Botao tipo="secundario" ocupado={ocupado} onClick={() => acao('desconectar')}>
            Desconectar
          </Botao>
        ) : (
          <Botao ocupado={ocupado} onClick={() => acao('conectar')}>
            {qr ? 'Gerar outro QR code' : 'Conectar WhatsApp'}
          </Botao>
        )}
      </div>
      {qr && (
        <div className="mt-3 flex flex-wrap items-center gap-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={qr} alt="QR code para conectar o WhatsApp" className="h-56 w-56 rounded-xl border border-border bg-white p-2" />
          <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
            <li>Abra o WhatsApp no celular.</li>
            <li>Toque em Mais opções (ou Configurações) e em Dispositivos conectados.</li>
            <li>Toque em Conectar um dispositivo e aponte para este código.</li>
          </ol>
        </div>
      )}
    </div>
  );
}

export function Integracoes({ estado, enviar, recarregar }: PropsDaAba) {
  const { integracoes, config } = estado;
  const [form, setForm] = useState({
    medico_email: config.medico_email,
    whatsapp_numero: config.whatsapp_numero,
    chave_pix: config.chave_pix,
    avisos_email: config.avisos_email,
    avisos_whatsapp: config.avisos_whatsapp,
    lembretes_agenda: config.lembretes_agenda,
  });
  const [salvando, setSalvando] = useState(false);
  const [testando, setTestando] = useState(false);
  async function salvar() {
    setSalvando(true);
    await enviar('PUT', '/config', form, 'Dados salvos.');
    setSalvando(false);
  }

  // O número da 2B Supply que manda os avisos: o médico só vê se já está ligado.
  const [avisosLigado, setAvisosLigado] = useState<boolean | null>(null);
  useEffect(() => {
    if (!integracoes.whatsapp) return void setAvisosLigado(false);
    void chamar<Conexao>('GET', '/whatsapp?alvo=avisos').then((r) => setAvisosLigado(r.ok ? r.dados.estado === 'open' : false));
  }, [integracoes.whatsapp]);

  async function testarAviso() {
    setTestando(true);
    const r = await chamar<{ email: boolean; whatsapp: boolean }>('POST', '/avisos');
    setTestando(false);
    if (!r.ok) return void toast.error(r.mensagem);
    const canais = [r.dados.email && 'e-mail', r.dados.whatsapp && 'WhatsApp'].filter(Boolean).join(' e ');
    toast.success(`Aviso enviado por ${canais}.`);
  }

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <section className={CARTAO}>
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <MessageCircle className="h-5 w-5 text-medico" aria-hidden /> Seu WhatsApp <Selo>Opcional</Selo>
          <Info>Só serve para mandar a nota e o Pix ao paciente particular pelo seu próprio número. Os avisos e a agenda não dependem disso: eles chegam no seu WhatsApp vindos do número da 2B Supply.</Info>
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">Não precisa de outro celular nem de outro chip. Funciona como o WhatsApp Web: você lê um QR code com o seu celular e pronto.</p>
        {!integracoes.whatsapp ? (
          <p className="mt-3 rounded-xl bg-amber-500/10 px-3 py-2 text-sm text-amber-900 dark:text-amber-200">O WhatsApp ainda não foi ligado no servidor. Fale com a 2B Supply.</p>
        ) : (
          <div className="mt-3">
            <ConexaoWhatsapp alvo="medico" aoConectar={() => void recarregar()} />
          </div>
        )}
      </section>

      <section className={CARTAO}>
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <BellRing className="h-5 w-5 text-medico" aria-hidden /> Avisos fora da tela
         <Info>Toda manhã, se houver algo parado (nota para pedir, nota para enviar, pagamento atrasado, cirurgia sem pagamento), você recebe um resumo. O aviso não leva nome de paciente.</Info></h2>
        <p className="mt-2 flex flex-wrap items-center gap-2 text-sm">
          Número de avisos da 2B Supply:{' '}
          {avisosLigado === null ? <Selo>Verificando</Selo> : avisosLigado ? <Selo cor="verde">Ligado</Selo> : <Selo cor="amarelo">Ainda não ligado</Selo>}
        </p>
        {avisosLigado === false && (
          <p className="mt-1 text-xs text-muted-foreground">Enquanto a 2B Supply liga esse número, os avisos chegam só por e-mail. Você não precisa fazer nada.</p>
        )}
        <div className="mt-3 grid gap-3">
          <label>
            <span className={ROTULO}>WhatsApp que recebe os avisos</span>
            <input value={form.whatsapp_numero} onChange={(e) => setForm({ ...form, whatsapp_numero: e.target.value })} placeholder="(21) 99999-9999" inputMode="tel" className={CAMPO} />
          </label>
          <label>
            <span className={ROTULO}>Seu e-mail (recebe os avisos e as respostas do contador e do hospital)</span>
            <input type="email" value={form.medico_email} onChange={(e) => setForm({ ...form, medico_email: e.target.value })} className={CAMPO} />
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.avisos_whatsapp} onChange={(e) => setForm({ ...form, avisos_whatsapp: e.target.checked })} /> Avisar por WhatsApp
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.avisos_email} onChange={(e) => setForm({ ...form, avisos_email: e.target.checked })} /> Avisar por e-mail
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.lembretes_agenda} onChange={(e) => setForm({ ...form, lembretes_agenda: e.target.checked })} /> Na véspera, mandar a agenda das cirurgias do dia seguinte
          </label>
          <label>
            <span className={ROTULO}>Sua chave Pix (vai na cobrança ao paciente)</span>
            <input value={form.chave_pix} onChange={(e) => setForm({ ...form, chave_pix: e.target.value })} className={CAMPO} />
          </label>
          <div className="flex flex-wrap gap-2">
            <Botao ocupado={salvando} onClick={salvar}>
              Salvar
            </Botao>
            <Botao tipo="secundario" ocupado={testando} onClick={testarAviso} titulo="Envia agora o resumo de hoje, com os dados já salvos">
              Enviar aviso de teste
            </Botao>
          </div>
        </div>
      </section>


      <section className={CARTAO}>
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <Mail className="h-5 w-5 text-medico" aria-hidden /> E-mail
        </h2>
        <div className="mt-2 space-y-3 text-sm">
          <div>
            <p className="font-medium">Envio automático {integracoes.email_envio ? <Selo cor="verde">Ligado</Selo> : <Selo cor="amarelo">Desligado no servidor</Selo>}</p>
            <p className="mt-0.5 text-muted-foreground">
              O pedido de nota ao contador, a nota ao hospital e a cobrança saem pelo sistema com um clique. A resposta volta para o seu e-mail e você recebe cópia do que foi enviado.
            </p>
          </div>
          <div>
            <p className="font-medium">Recebimento automático {integracoes.email_entrada ? <Selo cor="verde">Ligado</Selo> : <Selo cor="amarelo">Desligado no servidor</Selo>}</p>
            {integracoes.email_entrada ? (
              <>
                <p className="mt-0.5 text-muted-foreground">
                  No seu e-mail, crie um encaminhamento automático dos e-mails dos hospitais para o endereço abaixo. Cada demonstrativo que chegar aparece na aba Demonstrativos, já lido, para você conferir.
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <code className="min-w-0 break-all rounded-lg bg-muted px-2 py-1 text-xs">{integracoes.email_entrada}</code>
                  <Botao
                    tipo="secundario"
                    onClick={() => navigator.clipboard.writeText(integracoes.email_entrada!).then(() => toast.success('Endereço copiado.'), () => toast.error('Não foi possível copiar.'))}
                  >
                    <Copy className="h-4 w-4" aria-hidden /> Copiar
                  </Botao>
                </div>
              </>
            ) : (
              <p className="mt-0.5 text-muted-foreground">Enquanto isso, cole o texto do e-mail ou importe o arquivo em &quot;Novo demonstrativo&quot;.</p>
            )}
          </div>
        </div>
      </section>

    </div>
  );
}
