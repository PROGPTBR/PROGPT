import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { TOUR_MEDICO } from '@/lib/medico/tour';
import { assinaturaFala, textoFalado } from '@/lib/onboarding/tour-voz';

const raiz = readFileSync('components/medico/AreaMedicaRoot.tsx', 'utf8');
const manifest: Record<string, string> = JSON.parse(readFileSync('public/tour/voz/manifest.json', 'utf8'));

describe('tour da Área Médica (sub-projeto 120)', () => {
  it('toda aba pedida existe na tela', () => {
    for (const s of TOUR_MEDICO) if (s.aba) expect(raiz, s.id).toContain(`id: '${s.aba}'`);
  });

  it('todo alvo existe na tela: âncora fixa ou item do menu', () => {
    for (const s of TOUR_MEDICO) {
      if (!s.target) continue;
      const fixo = /data-tour="(medico-[a-z]+)"/.exec(s.target);
      if (fixo && !fixo[1]!.startsWith('medico-nav-')) expect(raiz, s.id).toContain(`data-tour="${fixo[1]}"`);
      if (s.target.includes('medico-nav-')) expect(raiz).toContain('data-tour={`medico-nav-${a.id}`}');
    }
  });

  it('todo passo tem a voz gravada com o texto atual', () => {
    const faltando = TOUR_MEDICO.filter((s) => !existsSync(`public/tour/voz/${s.id}.mp3`) || manifest[s.id] !== assinaturaFala(textoFalado(s))).map((s) => s.id);
    expect(faltando).toEqual([]);
  });

  it('textos sem travessão e com ids únicos', () => {
    expect(new Set(TOUR_MEDICO.map((s) => s.id)).size).toBe(TOUR_MEDICO.length);
    for (const s of TOUR_MEDICO) expect(`${s.title} ${s.body}`, s.id).not.toMatch(/[—–]/);
  });
});
