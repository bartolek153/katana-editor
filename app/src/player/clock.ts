/**
 * Relógio comum entre a backing track e a gravação USB.
 *
 * O módulo `katana-player` registra âncoras (`getClockLog`): no instante `ns` (System.nanoTime =
 * CLOCK_MONOTONIC, em ns) o quadro `frame` (48 kHz) da música estava saindo no fone/alto-falante, andando
 * `speed` quadros da música por quadro de tempo real (0 = parado). A captura USB carimba suas amostras no
 * mesmo relógio; daí:
 *
 *   quadro da música ouvido quando a captura recebeu a amostra do instante t
 *     = musicFrameAt(log, t − atrasoCalibrado)
 *
 * Funções puras (testadas com node:test).
 */

export const RATE = 48000;
export const FLAG_PRECISE = 1;
export const FLAG_JUMP = 2;

export type ClockLog = { ns: number[]; frame: number[]; speed: number[]; flags: number[] };

/** Último índice com ns ≤ t (−1 se nenhum). Em empate fica com o último (depois de um salto). */
export function anchorIndex(log: ClockLog, t: number): number {
  let lo = 0;
  let hi = log.ns.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (log.ns[mid] <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/** Os dois pontos podem ser ligados por uma reta (mesmo trecho, tocando, sem salto entre eles)? */
function joinable(log: ClockLog, i: number): boolean {
  const j = i + 1;
  return (
    j < log.ns.length &&
    (log.flags[i] & FLAG_JUMP) === 0 &&
    log.speed[i] > 0 &&
    log.speed[j] > 0 &&
    log.ns[j] > log.ns[i] &&
    log.frame[j] >= log.frame[i]
  );
}

/**
 * Quadro da música (48 kHz, fracionário) saindo no instante `t` (ns). Entre duas âncoras do mesmo trecho
 * interpola (absorve a deriva entre o relógio do áudio e o do sistema); depois da última, extrapola pela
 * velocidade. null antes da primeira âncora.
 */
export function musicFrameAt(log: ClockLog, t: number): number | null {
  const i = anchorIndex(log, t);
  if (i < 0) return null;
  if (joinable(log, i) && t <= log.ns[i + 1]) {
    const f = (t - log.ns[i]) / (log.ns[i + 1] - log.ns[i]);
    return log.frame[i] + f * (log.frame[i + 1] - log.frame[i]);
  }
  return log.frame[i] + ((t - log.ns[i]) * RATE * log.speed[i]) / 1e9;
}

/**
 * Primeiro instante (ns) ≥ `fromNs` em que o quadro `frame` da música sai no fone; null se não está no
 * registro (ainda não tocou, ou foi pulado). Com loop, cada volta é uma ocorrência: use `fromNs`.
 */
export function nsOfMusicFrame(log: ClockLog, frame: number, fromNs = -Infinity): number | null {
  const n = log.ns.length;
  for (let i = Math.max(0, anchorIndex(log, fromNs)); i < n; i++) {
    if (log.speed[i] <= 0) continue;
    const f0 = log.frame[i];
    let t: number;
    if (joinable(log, i)) {
      const f1 = log.frame[i + 1];
      if (frame < f0 || frame > f1 || f1 === f0) continue;
      t = log.ns[i] + ((frame - f0) / (f1 - f0)) * (log.ns[i + 1] - log.ns[i]);
    } else {
      if (frame < f0) continue;
      t = log.ns[i] + ((frame - f0) / (RATE * log.speed[i])) * 1e9;
      if (i + 1 < n && t > log.ns[i + 1]) continue; // passou do trecho antes de chegar no quadro
    }
    if (t >= fromNs) return t;
  }
  return null;
}

/** Quadros das batidas do clique (batida 1 em `beatFrame`, `bpm` da música) dentro de [f0, f1). */
export function beatFrames(beatFrame: number, bpm: number, f0: number, f1: number): number[] {
  const period = (RATE * 60) / bpm;
  const out: number[] = [];
  for (let k = Math.ceil((f0 - beatFrame) / period); ; k++) {
    const f = beatFrame + k * period;
    if (f >= f1) break;
    out.push(f);
  }
  return out;
}

/**
 * Instantes (ns) em que os cliques foram ouvidos entre `fromNs` e `toNs` — a entrada de
 * `estimateDelay` (em ms) na calibração.
 */
export function clickTimesNs(log: ClockLog, beatFrame: number, bpm: number, fromNs: number, toNs: number): number[] {
  const f0 = musicFrameAt(log, fromNs);
  const f1 = musicFrameAt(log, toNs);
  if (f0 == null || f1 == null || f1 <= f0) return [];
  const out: number[] = [];
  let from = fromNs;
  for (const f of beatFrames(beatFrame, bpm, f0, f1)) {
    const t = nsOfMusicFrame(log, f, from);
    if (t != null && t <= toNs) {
      out.push(t);
      from = t;
    }
  }
  return out;
}

/** Quadro da música para uma amostra capturada no instante `captureNs`, com o atraso calibrado (ms). */
export function captureToMusicFrame(log: ClockLog, captureNs: number, delayMs: number): number | null {
  return musicFrameAt(log, captureNs - delayMs * 1e6);
}

export const framesToMs = (f: number) => (f * 1000) / RATE;
export const msToFrames = (ms: number) => Math.round((ms * RATE) / 1000);
