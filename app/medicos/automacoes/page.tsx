import { redirect } from 'next/navigation';

// A entrada pública da Área Médica vive em /medicos; o dashboard autenticado
// usa /area-medica e abas. Mantemos este endereço como atalho compatível.
export default function MedicosAutomacoesPage() {
  redirect('/area-medica?aba=automacoes');
}
