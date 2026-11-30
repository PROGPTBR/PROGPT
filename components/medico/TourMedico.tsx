'use client';

import { useCallback, useEffect, useState } from 'react';

import { ProductTour } from '@/components/onboarding/ProductTour';
import { TOUR_MEDICO, TOUR_MEDICO_EVENT } from '@/lib/medico/tour';

// Anfitrião do tour da Área Médica (sub-projeto 120). Abre sozinho no primeiro
// acesso (`inicial`) e de novo pelo botão "Ver o tour". Concluir ou pular grava
// que a pessoa já viu, no cadastro dela, para não abrir em outro aparelho.

export function TourMedico({ inicial, aoAbrir }: { inicial: boolean; aoAbrir: () => void }) {
  const [aberto, setAberto] = useState(false);
  const [index, setIndex] = useState(0);

  const abrir = useCallback(() => {
    aoAbrir();
    setIndex(0);
    setAberto(true);
  }, [aoAbrir]);

  useEffect(() => {
    if (inicial) abrir();
    // só no primeiro desenho
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    window.addEventListener(TOUR_MEDICO_EVENT, abrir);
    return () => window.removeEventListener(TOUR_MEDICO_EVENT, abrir);
  }, [abrir]);

  if (!aberto) return null;
  return (
    <ProductTour
      step={TOUR_MEDICO[index]!}
      index={index}
      total={TOUR_MEDICO.length}
      onNext={() => setIndex((i) => Math.min(i + 1, TOUR_MEDICO.length - 1))}
      onBack={() => setIndex((i) => Math.max(i - 1, 0))}
      onFinish={() => {
        setAberto(false);
        void fetch('/api/medico/tour', { method: 'POST' }).catch(() => undefined);
      }}
    />
  );
}

export function abrirTourMedico() {
  window.dispatchEvent(new Event(TOUR_MEDICO_EVENT));
}
