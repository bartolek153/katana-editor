/**
 * Relógio da música ajustado por retas: o registro de âncoras do player (`ClockLog`) é ruidoso (cada
 * timestamp do AudioTrack oscila uns ms) e, no primeiro segundo depois do play, as âncoras são estimativas
 * (cabeça de leitura − atraso informado) que podem errar centenas de ms no Bluetooth. Mas a saída de áudio
 * anda a um ritmo constante: em cada trecho contínuo (entre play/pausa/salto) o quadro da música é uma reta
 * do tempo. Aqui cada trecho vira uma reta ajustada nas âncoras precisas (mínimos quadrados, sem os pontos
 * fora da curva). Medido no celular (07/12, 84 s no fone BT): resíduo 2,7 ms, sem tendência, deriva 10 ppm.
 */
import { ClockLog, FLAG_JUMP, FLAG_PRECISE, RATE } from './clock';

export type ClockSeg = {
  /** Trecho vale de t0 (1ª âncora) até t1 (pausa/salto; Infinity = continua). ns. */
  t0: number;
  t1: number;
  /** quadro(t) = f0 + b·(t − tRef); b em quadros por ns. */
  tRef: number;
  f0: number;
  b: number;
  speed: number;
  /** Âncoras usadas no ajuste e desvio padrão do resíduo (ms). */
  n: number;
  sdMs: number;
};

const MIN_FIT_SPAN_NS = 1e9; // com menos de 1 s de âncoras precisas, só o deslocamento é ajustado

function fit(ts: number[], fs: number[], tRef: number, bNominal: number): { f0: number; b: number; sd: number } {
  const n = ts.length;
  const span = ts[n - 1] - ts[0];
  let b = bNominal;
  let f0: number;
  if (n >= 3 && span >= MIN_FIT_SPAN_NS) {
    const xs = ts.map((t) => t - tRef);
    const mx = xs.reduce((s, x) => s + x, 0) / n;
    const my = fs.reduce((s, y) => s + y, 0) / n;
    let sxy = 0;
    let sxx = 0;
    for (let i = 0; i < n; i++) {
      sxy += (xs[i] - mx) * (fs[i] - my);
      sxx += (xs[i] - mx) ** 2;
    }
    b = sxx > 0 ? sxy / sxx : bNominal;
    // ritmo absurdo (> 1 % do nominal): fica o nominal
    if (Math.abs(b / bNominal - 1) > 0.01) b = bNominal;
    f0 = my - b * mx;
  } else {
    const offs = ts.map((t, i) => fs[i] - b * (t - tRef)).sort((x, y) => x - y);
    f0 = offs[n >> 1];
  }
  let ss = 0;
  for (let i = 0; i < n; i++) ss += (fs[i] - (f0 + b * (ts[i] - tRef))) ** 2;
  return { f0, b, sd: Math.sqrt(ss / n) };
}

/** Retas do relógio, em ordem de tempo. */
export function fitClock(log: ClockLog): ClockSeg[] {
  const segs: ClockSeg[] = [];
  const n = log.ns.length;
  let i = 0;
  while (i < n) {
    if (log.speed[i] <= 0) {
      i++;
      continue;
    }
    // trecho: âncoras seguidas com a mesma velocidade, sem salto, quadro andando para a frente
    const speed = log.speed[i];
    const idx: number[] = [i];
    let j = i;
    while (!(log.flags[j] & FLAG_JUMP)) {
      const k = j + 1;
      if (k >= n || log.speed[k] <= 0 || Math.abs(log.speed[k] - speed) > 1e-3) break;
      // quadro voltando entre duas âncoras precisas sem flag de salto: trata como salto. Da estimativa do
      // começo para o 1º timestamp o quadro pode voltar (a estimativa errou) e é o mesmo trecho.
      if (log.frame[k] < log.frame[j] && log.flags[j] & FLAG_PRECISE && log.flags[k] & FLAG_PRECISE) break;
      idx.push(k);
      j = k;
    }
    const end = j + 1 < n ? log.ns[j + 1] : Infinity;
    const precise = idx.filter((k) => log.flags[k] & FLAG_PRECISE);
    const use = precise.length >= 2 ? precise : idx;
    const tRef = log.ns[idx[0]];
    const bNom = (RATE * speed) / 1e9;
    let ts = use.map((k) => log.ns[k]);
    let fs = use.map((k) => log.frame[k]);
    let r = fit(ts, fs, tRef, bNom);
    // sem os fora da curva (> 3 dp, no mínimo 5 ms) e ajusta de novo
    const lim = Math.max(3 * r.sd, 0.005 * RATE * speed);
    const keep = ts.map((t, q) => Math.abs(fs[q] - (r.f0 + r.b * (t - tRef))) <= lim);
    if (keep.some((k) => !k) && keep.filter(Boolean).length >= 2) {
      ts = ts.filter((_, q) => keep[q]);
      fs = fs.filter((_, q) => keep[q]);
      r = fit(ts, fs, tRef, bNom);
    }
    segs.push({ t0: tRef, t1: end, tRef, f0: r.f0, b: r.b, speed, n: ts.length, sdMs: (r.sd / (RATE * speed)) * 1000 });
    i = j + 1;
  }
  return segs;
}

/** Trecho tocando no instante t (null = parada, antes de começar ou depois de pausar). */
export function segAt(segs: ClockSeg[], t: number): ClockSeg | null {
  let lo = 0;
  let hi = segs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (segs[mid].t0 <= t) lo = mid + 1;
    else hi = mid;
  }
  const s = segs[lo - 1];
  return s && t < s.t1 ? s : null;
}

/** Quadro da música saindo no instante t pela reta; null se parada ou antes do 1º quadro (silêncio inicial). */
export function fittedFrameAt(segs: ClockSeg[], t: number): number | null {
  const s = segAt(segs, t);
  if (!s) return null;
  const f = s.f0 + s.b * (t - s.tRef);
  return f >= 0 ? f : null;
}

/** Instantes (ns) em [fromNs, toNs] em que as batidas do clique saíram (batida em `beatFrame`, `bpm`). */
export function fittedClickTimesNs(segs: ClockSeg[], beatFrame: number, bpm: number, fromNs: number, toNs: number): number[] {
  const period = (RATE * 60) / bpm;
  const out: number[] = [];
  for (const s of segs) {
    const a = Math.max(s.t0, fromNs);
    const z = Math.min(s.t1, toNs);
    if (z <= a) continue;
    const fa = Math.max(0, s.f0 + s.b * (a - s.tRef));
    const fz = s.f0 + s.b * (z - s.tRef);
    for (let k = Math.ceil((fa - beatFrame) / period); ; k++) {
      const f = beatFrame + k * period;
      if (f > fz) break;
      const t = s.tRef + (f - s.f0) / s.b;
      if (t >= a && t <= z) out.push(t);
    }
  }
  return out;
}
