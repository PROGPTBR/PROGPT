import type { Metadata, Viewport } from 'next';
import { ThemeProvider } from '@/components/theme-provider';
import { Toaster } from '@/components/ui/sonner';
import { CookieConsent } from '@/components/legal/CookieConsent';
import { ServiceWorkerRegister } from '@/components/pwa/ServiceWorkerRegister';
import { TourHost } from '@/components/onboarding/TourHost';
import './globals.css';

export const metadata: Metadata = {
  title: '2BSUPPLY.IA · IA de procurement pra gestores brasileiros',
  description:
    'A IA de Strategic Sourcing da 2BSUPPLY: chat especialista + Dezenas de assistentes (RFP, Kraljic, Porter, Negociação, ABC, Financeiro, Perfil) que entregam .docx e .xlsx prontos. Free pra sempre · Pro R$ 127,99/mês.',
  manifest: '/manifest.webmanifest',
  applicationName: '2BSUPPLY.IA',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: '2BSUPPLY.IA',
  },
  icons: {
    icon: '/icon-192.png',
    apple: '/apple-touch-icon.png',
  },
};

export const viewport: Viewport = {
  themeColor: '#0a0f1a',
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
  viewportFit: 'cover',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR" suppressHydrationWarning>
      <head>
        <link rel="preload" href="/fonts/inter/latin.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
      </head>
      <body>
        {/* Dark premium é o tema padrão da 2BSUPPLY.IA (paleta cyan→azul do logo).
            O modo claro fica disponível via o toggle no header — sem
            enableSystem para o cliente escolher explicitamente. */}
        <ThemeProvider
          attribute="class"
          defaultTheme="dark"
          enableSystem={false}
          disableTransitionOnChange
        >
          {children}
          <Toaster />
          <CookieConsent />
          <ServiceWorkerRegister />
          {/* Tour guiado: vive aqui para sobreviver à navegação entre páginas. */}
          <TourHost />
        </ThemeProvider>
      </body>
    </html>
  );
}
