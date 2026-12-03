import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';

import { getProfile, requireUser, NotAuthenticated } from '@/lib/auth';
import { AreaMedicaRoot } from '@/components/medico/AreaMedicaRoot';
import { soAreaMedica } from '@/lib/medico/acesso';
import { usuarioComAreaMedica } from '@/lib/medico/acesso-servidor';
import { ShellDoMedico } from '@/components/medico/ShellDoMedico';
import { estadoCompleto } from '@/lib/medico/integracoes';
import { getServerSupabase } from '@/lib/db/supabase';
import { precisaDoInicio } from '@/lib/medico/inicio';
import { hojeEmBrasilia } from '@/lib/vitrine/datas';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Área Médica' };

// Área Médica (sub-projeto 100): área particular. Quem não foi liberado
// recebe 404, como se a tela não existisse.
export default async function AreaMedicaPage({ searchParams }: { searchParams: { aba?: string; banco?: string; motivo?: string } }) {
  let user;
  try {
    user = await requireUser();
  } catch (err) {
    if (err instanceof NotAuthenticated) redirect('/login?next=/area-medica');
    throw err;
  }
  if (!(await usuarioComAreaMedica(user))) notFound();
  // Entrou com a senha temporária: antes de tudo, cria a senha dele.
  if (user.user_metadata?.trocar_senha === true) redirect('/area-medica/primeira-senha');

  const perfil = await getProfile(user.id).catch(() => null);
  const estado = await estadoCompleto(user.id);
  // Conta nova: primeiro o formulário de início (o que só o médico sabe).
  if (precisaDoInicio(estado) && !searchParams.aba) redirect('/area-medica/inicio');
  // Tour de primeiro acesso (sub-projeto 120): abre enquanto o médico não concluiu nem pulou.
  const { data: tour } = await getServerSupabase().from('medico_config').select('tour_visto_em').eq('user_id', user.id).maybeSingle();
  const conteudo = (
    <AreaMedicaRoot
      key={searchParams.aba}
      mostrarTour={!tour?.tour_visto_em}
      estadoInicial={estado}
      hoje={hojeEmBrasilia()}
      abaInicial={searchParams.aba}
      // Só a equipe da 2B Supply (super admin) vê o atalho para o sistema de
      // compras. Médico e equipe do médico ficam só na Área Médica (25/11/2026).
      linkDoSistema={perfil?.super_admin === true && !soAreaMedica(perfil?.area_medica)}
      aviso={
        searchParams.banco === 'conectado'
          ? { ok: true, texto: 'Conta do BTG ligada. Os próximos créditos e débitos entram sozinhos.' }
          : searchParams.banco === 'erro'
            ? { ok: false, texto: (searchParams.motivo ?? 'Não foi possível ligar a conta do BTG.').slice(0, 200) }
            : undefined
      }
    />
  );

  // A Área Médica tem sempre a moldura dela, para qualquer conta: é um produto à parte.
  return <ShellDoMedico>{conteudo}</ShellDoMedico>;
}
