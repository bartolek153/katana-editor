/** Valor digitado pelo usuário (nas unidades mostradas) -> valor do controle. null = inválido. */
import { Control, showValue } from '../protocol/params';

function hz(txt: string): number {
  const n = parseFloat(txt.replace(',', '.'));
  return /k/i.test(txt) ? n * 1000 : n;
}

export function parseTyped(c: Control, txt: string): number | null {
  const s = txt.trim();
  if (!s) return null;
  const clamp = (v: number) => Math.max(c.min, Math.min(c.max, v));

  // listas de nomes (tipos, frequências "1.25 kHz", "FLAT", Q...)
  const named = c.values?.length || c.options?.length;
  if (named) {
    const all: [number, string][] = [];
    for (let v = c.min; v <= c.max; v++) all.push([v, showValue(c, v)]);
    const norm = (x: string) => x.toLowerCase().replace(/\s+/g, '');
    const exact = all.find(([, t]) => norm(t) === norm(s)) ?? all.find(([, t]) => norm(t).startsWith(norm(s)));
    if (exact && !/^[\d.,]+k?$/i.test(s)) return exact[0];
    const want = hz(s);
    if (!isFinite(want)) return exact ? exact[0] : null;
    let best: number | null = null;
    let bd = Infinity;
    for (const [v, t] of all) {
      const n = hz(t);
      if (!isFinite(n)) continue;
      const d = n > 0 && want > 0 ? Math.abs(Math.log(n) - Math.log(want)) : Math.abs(n - want);
      if (d < bd) {
        bd = d;
        best = v;
      }
    }
    return best;
  }

  const n = parseFloat(s.replace(',', '.').replace(/[^0-9.\-+]/g, ''));
  if (!isFinite(n)) return null;
  const f = (c.fmt ?? '').replace(/\s/g, '');
  if (f.includes('value/2')) return clamp(Math.round(n * 2));
  if (f.includes('value/10')) return clamp(Math.round(n * 10));
  if (f.includes('value*2')) return clamp(Math.round(n / 2));
  return clamp(Math.round(n));
}

/** Texto inicial do campo ao começar a digitar. */
export function draftText(c: Control, v: number): string {
  if (c.values?.length || c.options?.length) return showValue(c, v);
  const f = (c.fmt ?? '').replace(/\s/g, '');
  if (f.includes('value/2')) return (v / 2).toFixed(1);
  if (f.includes('value/10')) return (v / 10).toFixed(1);
  if (f.includes('value*2')) return String(v * 2);
  return String(v);
}
