/**
 * Alinhar uma tomada (gravação USB) com a música que tocava no fone (tocar junto).
 *
 * A captura informa o instante (CLOCK_MONOTONIC) do 1º e do último quadro da tomada (`startNs`/`endNs`);
 * o player guarda o registro de âncoras do relógio comum (`ClockLog`). Com o atraso calibrado (ms), o
 * quadro i da tomada foi tocado ouvindo o quadro `captureToMusicFrame(log, ns(i), atraso)` da música.
 *
 * `takeMap` resume isso num mapa curto [quadroTomada, quadroMúsica, …] (quadroMúsica −1 = música parada),
 * com a velocidade em cada ponto, para o `mixTake` nativo (que passa a música pelo Sonic com a mesma
 * velocidade e tom do player, ver MusicRender.kt), e `detectOnsets` + `calibrateFromTake` medem o atraso tocando junto com o clique.
 * Funções puras (testadas com node:test).
 */
import { estimateDelay, pairClicksWithNotes, CalibrationOptions, CalibrationResult } from './calibration';
import { ClockLog, RATE, anchorIndex } from './clock';
import { fitClock, fittedFrameAt, segAt } from './clockFit';

/** Instante (ns) do quadro i da tomada: reta entre o 1º e o fim do último (absorve a deriva do amp). */
export function takeFrameNs(i: number, startNs: number, endNs: number, frames: number): number {
  if (frames <= 0) return startNs;
  return startNs + (i * (endNs - startNs)) / frames;
}

/** Velocidade da música no instante t (0 = parada ou antes de começar). */
export function speedAt(log: ClockLog, t: number): number {
  const i = anchorIndex(log, t);
  return i < 0 ? 0 : log.speed[i];
}

export type TakeMapInfo = {
  /** [quadroTomada, quadroMúsica, …]; quadroMúsica −1 = parada. Quadros da tomada crescentes. */
  map: number[];
  /** Velocidade da música em cada ponto do mapa (0 = parada). */
  mapSpeeds: number[];
  /** Quadro da música ouvido no 1º quadro da tomada (null = parada). */
  musicStartFrame: number | null;
  /** Fração da tomada com a música tocando. */
  playingFraction: number;
  /** Velocidades vistas com a música tocando (arredondadas a 0,01). */
  speeds: number[];
  /** Saltos (loop, seek) durante a tomada. */
  jumps: number;
};

/**
 * Amostra o alinhamento a cada `step` quadros (5 ms) e guarda só os pontos necessários: onde a música
 * deixa de andar junto (salto, pausa, troca de velocidade) entram a amostra anterior e a nova, para o nativo
 * interpolar os trechos contínuos (`mapContinuous`) e seguir com a velocidade do ponto a partir de cada salto.
 */
export function takeMap(log: ClockLog, startNs: number, endNs: number, frames: number, delayMs: number, step = 240): TakeMapInfo {
  type Pt = { i: number; m: number; sp: number };
  const map: number[] = [];
  const mapSpeeds: number[] = [];
  const speeds = new Set<number>();
  let playing = 0;
  let samples = 0;
  let jumps = 0;
  let last: Pt | null = null; // último ponto guardado
  let prev: Pt | null = null; // última amostra
  let musicStartFrame: number | null = null;
  const segs = fitClock(log); // retas: sem o ruído das âncoras nem as estimativas do 1º segundo
  const keep = (p: Pt) => {
    if (map.length >= 2 && map[map.length - 2] === p.i) return p;
    map.push(p.i, p.m);
    mapSpeeds.push(p.m < 0 ? 0 : p.sp);
    return p;
  };
  for (let i = 0; ; i = Math.min(frames, i + step)) {
    const t = takeFrameNs(i, startNs, endNs, frames) - delayMs * 1e6;
    const seg = segAt(segs, t);
    const sp = seg ? seg.speed : 0;
    const f = seg ? fittedFrameAt(segs, t) : null;
    const cur: Pt = { i, m: f == null ? -1 : f, sp };
    if (i === 0) musicStartFrame = cur.m >= 0 ? cur.m : null;
    samples++;
    if (cur.m >= 0) {
      playing++;
      speeds.add(Math.round(sp * 100) / 100);
    }
    if (!last) last = keep(cur);
    else {
      // continua o trecho se andou o esperado desde a amostra anterior (a deriva lenta entre os relógios
      // fica dentro do trecho: o nativo interpola entre os pontos das pontas)
      const p = prev!;
      const same = cur.m < 0 ? p.m < 0 : p.m >= 0 && cur.sp === p.sp && Math.abs(cur.m - (p.m + (i - p.i) * sp)) <= 2;
      if (!same) {
        if (p.i !== last.i) keep(p); // fecha o trecho contínuo
        if (cur.m >= 0 && p.m >= 0 && cur.sp === p.sp) jumps++; // troca de velocidade não é salto
        last = keep(cur);
      }
    }
    prev = cur;
    if (i >= frames) break;
  }
  if (prev && last && prev.i !== last.i) keep(prev);
  return {
    map,
    mapSpeeds,
    musicStartFrame,
    playingFraction: samples ? playing / samples : 0,
    speeds: [...speeds].sort((a, b) => a - b),
    jumps,
  };
}

/**
 * Dois pontos do mapa são o mesmo trecho contínuo (interpolar entre eles)? A música andou o que a tomada
 * andou vezes a velocidade, com folga para a deriva entre os relógios (até 0,1 %). Igual ao Mix.kt.
 */
export function mapContinuous(t0: number, m0: number, t1: number, m1: number, speed = 1): boolean {
  return m0 >= 0 && m1 >= 0 && t1 > t0 && Math.abs(m1 - m0 - (t1 - t0) * speed) < 2 + 0.001 * (t1 - t0);
}

/**
 * Dá para misturar com a música? Velocidade (50–150 %) e tom não impedem mais: o nativo passa a música pelo
 * Sonic como o player fez. Só não dá se a música não tocou, ou se o tom mudou no meio da tomada (o tom não
 * fica no relógio; o mix usaria o do começo). `pitchEnd` = tom ao parar.
 */
export function mixProblem(info: Pick<TakeMapInfo, 'playingFraction'>, pitch: number, pitchEnd = pitch): string | null {
  if (!(info.playingFraction > 0)) return 'a música não tocou durante a tomada';
  if (pitchEnd !== pitch) return 'o tom da música mudou durante a tomada';
  return null;
}

// ---------------- ataques de notas (calibração) ----------------

export type OnsetOptions = {
  /** Subida mínima (razão) em relação ao nível de antes: 2 ≈ +6 dB. */
  rise?: number;
  /** Nível mínimo acima do ruído de fundo (razão): 10 = +20 dB. */
  aboveFloor?: number;
  /** Nível mínimo absoluto (pico linear): 3e-4 = −70 dBFS (notas do seco: −35 a −50; ruído: −90). */
  minLevel?: number;
  /** Tempo mínimo entre dois ataques (ms). */
  refractoryMs?: number;
};

/**
 * Ataques de notas numa envoltória de picos (`env[k]` = pico absoluto do bloco k de `hopMs` ms).
 * Ataque = o bloco sobe `rise` vezes acima do maior dos 15 ms anteriores (descontando 3 ms) e fica
 * `aboveFloor` vezes acima do ruído (percentil 5: a contagem do clique dá o silêncio). Devolve o início de cada ataque em ms (o 1º bloco da
 * subida que passa da metade do caminho entre o nível anterior e o pico do ataque).
 */
export function detectOnsets(env: ArrayLike<number>, hopMs: number, opts: OnsetOptions = {}): number[] {
  const rise = opts.rise ?? 2;
  const aboveFloor = opts.aboveFloor ?? 10;
  const minLevel = opts.minLevel ?? 3e-4;
  const refractory = Math.max(1, Math.round((opts.refractoryMs ?? 120) / hopMs));
  const n = env.length;
  if (n === 0) return [];
  const sorted = Array.from(env).sort((a, b) => a - b);
  const floor = Math.max(sorted[Math.floor(n * 0.05)], 1e-6);
  const gap = Math.max(1, Math.round(3 / hopMs));
  const win = Math.max(1, Math.round(15 / hopMs));
  const out: number[] = [];
  let lastK = -Infinity;
  for (let k = gap + 1; k < n; k++) {
    if (k - lastK < refractory) continue;
    const v = env[k];
    if (v < floor * aboveFloor || v < minLevel) continue;
    let before = floor;
    for (let j = Math.max(0, k - gap - win); j < k - gap; j++) before = Math.max(before, env[j]);
    if (v < before * rise) continue;
    // pico do ataque nos próximos 5 ms e começo da subida
    let peak = v;
    for (let j = k; j < Math.min(n, k + Math.round(5 / hopMs) + 1); j++) peak = Math.max(peak, env[j]);
    const half = before + (peak - before) / 2;
    let s = k;
    while (s > 0 && s > k - gap && env[s - 1] > half) s--;
    // o próprio bloco k pode estar abaixo da metade: avança até passar
    while (s < n - 1 && env[s] < half) s++;
    out.push(s * hopMs);
    lastK = k;
  }
  return out;
}

export type TakeCalibration = CalibrationResult & {
  notes: number;
  clicks: number;
  /** Ruído de fundo (percentil 5) e maior pico da envoltória, em dBFS (diagnóstico). */
  floorDb: number;
  peakDb: number;
  /** Por clique: [instante do clique desde o início da tomada (s), nota − clique (ms) ou null]. */
  pairs: [number, number | null][];
};

export type TakeCalibrationOptions = {
  /** Primeiros cliques ignorados (contagem). */
  skipClicks?: number;
  onset?: OnsetOptions;
  delay?: CalibrationOptions;
};

const toDb = (x: number) => (x > 0 ? 20 * Math.log10(x) : -150);

/**
 * Atraso a compensar a partir de uma tomada tocando junto com o clique: envoltória do seco (`env`, blocos
 * de `hop` quadros), tempo da tomada e instantes em que os cliques saíram (`clickTimesNs`). Os primeiros
 * `skipClicks` cliques são a contagem (não precisa tocar).
 */
export function calibrateFromTake(
  env: ArrayLike<number>, hop: number, startNs: number, endNs: number, frames: number, clicksNs: number[],
  opts: TakeCalibrationOptions = {},
): TakeCalibration {
  const skipClicks = opts.skipClicks ?? 4;
  const hopMs = (hop * 1000) / RATE;
  const onsets = detectOnsets(env, hopMs, opts.onset);
  const sorted = Array.from(env).sort((a, b) => a - b);
  const floorDb = toDb(sorted[Math.floor(sorted.length * 0.05)] ?? 0);
  const peakDb = toDb(sorted[sorted.length - 1] ?? 0);
  const notesMs = onsets.map((ms) => takeFrameNs((ms / 1000) * RATE, startNs, endNs, frames) / 1e6);
  const clicksMs = clicksNs.slice(skipClicks).map((t) => t / 1e6);
  // nota antes do clique da contagem não conta: só depois do 1º clique que vale
  const first = clicksMs.length ? clicksMs[0] - 150 : Infinity;
  const notes = notesMs.filter((t) => t >= first);
  const r = estimateDelay(clicksMs, notes, opts.delay);
  const sorted0 = [...clicksMs].sort((a, b) => a - b);
  const diffs = pairClicksWithNotes(sorted0, notes, opts.delay?.minMs ?? -80, opts.delay?.maxMs ?? 600);
  const pairs = sorted0.map((c, i) => [Math.round(c - startNs / 1e6) / 1000, diffs[i] == null ? null : Math.round(diffs[i]! * 10) / 10] as [number, number | null]);
  return { ...r, notes: notesMs.length, clicks: clicksMs.length, floorDb, peakDb, pairs };
}
