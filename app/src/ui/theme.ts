/** Cores do protótipo aprovado (fundo escuro, destaque azul). */
export const C = {
  bg: '#141518',
  band: '#18191D',
  panel: '#1E2024',
  card: '#23252A',
  control: '#26282D',
  line: '#26282D',
  line2: '#2F3238',
  border: '#33363C',
  border2: '#44474E',
  track: '#2C2F35',
  text: '#ECEDEE',
  muted: '#A3A7AE',
  faint: '#7D828A',
  accent: '#58A6FF', // texto e traços
  accentFill: '#1F6FEB', // preenchimentos
  ledOff: '#3A3D43',
  ok: '#3FB950',
  warn: '#E8B500',
};

/** Sombra brilhante de uma cor (pedais escuros são clareados, senão a sombra some no fundo). */
export function glow(hex: string, spread = 3): string {
  const c = glowColor(hex);
  return `0 0 0 1.5px ${c}, 0 0 16px ${spread}px ${c}A6`;
}

export function glowColor(hex: string): string {
  const r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
  const l = 0.299 * r + 0.587 * g + 0.114 * b;
  if (l >= 90) return hex;
  const k = l < 40 ? 0.55 : 0.35;
  const mix = (x: number) => Math.round(x + (200 - x) * k).toString(16).padStart(2, '0');
  return '#' + mix(r) + mix(g) + mix(b);
}
