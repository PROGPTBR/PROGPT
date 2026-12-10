export function competenciaCanonica(texto?: string | null): string | null {
  const iso = /^(\d{4})[-/](\d{1,2})$/.exec(texto?.trim() ?? '');
  const br = /^(\d{1,2})[/.-](\d{4})$/.exec(texto?.trim() ?? '');
  const ano = iso?.[1] ?? br?.[2];
  const mes = Number(iso?.[2] ?? br?.[1]);
  return ano && mes >= 1 && mes <= 12 ? `${ano}-${String(mes).padStart(2, '0')}` : null;
}

export function competenciaBr(texto?: string | null): string {
  const valor = competenciaCanonica(texto);
  return valor ? `${valor.slice(5)}/${valor.slice(0, 4)}` : texto?.trim() || 'Não informada';
}
