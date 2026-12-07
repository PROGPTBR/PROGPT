// Agendador interno (sub-projeto 101). O Railway roda o Next como processo de
// longa duração, então um temporizador aqui dentro basta para a rodada diária
// de avisos da Área Médica, sem serviço de cron separado.
//
// A cada 15 minutos confere se é de manhã em Brasília; a rodada em si é
// idempotente (cada médico é reservado por um UPDATE condicional no banco),
// então rodar várias vezes, ou em mais de uma réplica, não duplica aviso.

const INTERVALO_MS = 15 * 60 * 1000;

export function iniciarAgendador() {
  if (process.env.APP_ENV !== 'production') return;

  const g = globalThis as { __areaMedicaAvisos?: boolean };
  if (g.__areaMedicaAvisos) return;
  g.__areaMedicaAvisos = true;

  let rodando = false;
  const rodar = async () => {
    if (rodando) return;
    rodando = true;
    try {
      // Mantém viva a autorização dos médicos no BTG (o refresh token vence em 10 dias).
      const { renovarConexoes } = await import('@/lib/medico/btg');
      await renovarConexoes().catch((e) => console.error('[medico/btg] renovação:', e instanceof Error ? e.message : e));

      // Verificações persistentes da Área Médica. Cada médico recebe um lease
      // no banco, portanto múltiplas réplicas não executam a mesma conta.
      const { executarAutomacoesAgendadas } = await import('@/lib/medico/automacao');
      await executarAutomacoesAgendadas().catch((e) => console.error('[medico/automacao] rodada:', e instanceof Error ? e.message : e));

      const { enviarAvisosDoDia, enviarLembretesDaAgenda, horaDeAvisar, horaDeLembrar } = await import('@/lib/medico/avisos');
      if (process.env.AREA_MEDICA_AVISOS === 'false') return;
      // Véspera: a agenda de amanhã, pelo WhatsApp.
      if (horaDeLembrar()) await enviarLembretesDaAgenda();
      if (!horaDeAvisar()) return;
      const r = await enviarAvisosDoDia();
      if (r.enviados > 0) console.log(`[medico/avisos] ${r.enviados} aviso(s) enviado(s)`);
    } catch (err) {
      console.error('[medico/avisos] rodada falhou:', err instanceof Error ? err.message : err);
    } finally {
      rodando = false;
    }
  };

  setTimeout(rodar, 60_000).unref?.();
  setInterval(rodar, INTERVALO_MS).unref?.();
}
