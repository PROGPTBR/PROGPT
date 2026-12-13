import { NextResponse } from 'next/server';
import { z } from 'zod';

import { getCurrentUser, getProfile } from '@/lib/auth';
import { getServerSupabase } from '@/lib/db/supabase';
import { sendEmail } from '@/lib/email/client';
import { recordAuditLog } from '@/lib/observability/audit-log';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Envia a mensagem de acesso ao médico pelo próprio sistema (sub-projeto 119):
// somente por e-mail para o endereço cadastrado da conta.

const Corpo = z.object({
  id: z.string().uuid(),
  texto: z.string().trim().min(20).max(6000),
});

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export async function POST(req: Request) {
  const user = await getCurrentUser();
  const profile = user ? await getProfile(user.id).catch(() => null) : null;
  if (!user || profile?.super_admin !== true) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  const body = Corpo.safeParse(await req.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: 'invalid_body', message: 'Mensagem inválida.' }, { status: 400 });
  const { id, texto } = body.data;

  const db = getServerSupabase();
  const [{ data: alvo }, { data: conta }] = await Promise.all([
    db.from('profiles').select('area_medica').eq('id', id).maybeSingle(),
    db.from('profiles_with_email').select('email').eq('id', id).maybeSingle(),
  ]);
  if (!alvo || !['medico', 'equipe'].includes(alvo.area_medica as string) || !conta?.email) return NextResponse.json({ error: 'not_found' }, { status: 404 });

  const email = await sendEmail({
    to: conta.email as string,
    subject: 'Seu acesso à Área Médica',
    text: texto.replace(/\*/g, ''),
    html: `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6;white-space:pre-wrap">${esc(texto).replace(/\*([^*\n]+)\*/g, '<strong>$1</strong>')}</div>`,
  });

  const whatsapp = 'desligado';

  // O texto leva a senha temporária: não vai para o log de auditoria.
  void recordAuditLog({ actorId: user.id, actorEmail: user.email ?? null, action: 'area_medica.access_message', resourceType: 'user', resourceId: id, metadata: { email: email.ok, whatsapp } });
  return NextResponse.json({ email: email.ok, whatsapp }, { headers: { 'Cache-Control': 'private, no-store' } });
}
