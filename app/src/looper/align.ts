/**
 * Alinhamento das camadas do looper (funções puras, testadas com node:test).
 *
 * O guitarrista ouve o loop pelo celular (fone/alto-falante) e toca a guitarra no amp; a captura USB e o
 * player usam o mesmo relógio (CLOCK_MONOTONIC). O player registra quando cada posição do loop saiu
 * (`ClockLog`; cada volta do loop é um salto), e a amostra capturada no instante t foi tocada ouvindo a
 * posição que saiu em t − atraso (atraso calibrado da saída, `syncDelays`). Então, para a volta escolhida:
 *
 *   posição p do loop → ouvida em h(p) (reta do relógio daquela volta) → capturada em h(p) + atraso
 *                     → quadro da tomada (h(p) + atraso − início da tomada) × taxa da captura
 *
 * O mapa resultante [p, quadro da tomada, …] vai para o `looperCut` nativo, que recorta a volta numa camada
 * de exatamente `length` quadros (com a emenda do loop).
 */
import { ClockLog } from '../player/clock';
import { ClockSeg, fitClock } from '../player/clockFit';
import { RATE } from './model';

/** No mapa para o nativo: quadro da tomada "sem dado" (LoopFiles.NO_DATA). */
export const NO_DATA = -1e15;
/** "Sem limite" para o maxTakeFrame (Infinity não atravessa a ponte com segurança). */
export const NO_LIMIT = 1e18;

export const lineFrameAt = (s: ClockSeg, t: number) => s.f0 + s.b * (t - s.tRef);
export const lineTimeAt = (s: ClockSeg, f: number) => s.tRef + (f - s.f0) / s.b;

/** Um trecho do relógio começa uma volta (começa perto do quadro 0)? */
function startsPass(s: ClockSeg, L: number): boolean {
  return lineFrameAt(s, s.t0) < Math.min(0.25 * L, RATE / 2);
}

/**
 * A volta que começou (posição 0 ouvida) perto de `approxNs`: índice do trecho do relógio e o instante exato
 * em que a posição 0 saiu. null se não há (o player não tocou essa volta).
 */
export function findPass(segs: ClockSeg[], approxNs: number, L: number, tolNs = 1.5e9): { seg: number; startNs: number } | null {
  let best: { seg: number; startNs: number } | null = null;
  for (let k = 0; k < segs.length; k++) {
    const s = segs[k];
    if (!startsPass(s, L)) continue;
    const tz = lineTimeAt(s, 0);
    if (Math.abs(tz - approxNs) > tolNs) continue;
    if (!best || Math.abs(tz - approxNs) < Math.abs(best.startNs - approxNs)) best = { seg: k, startNs: tz };
  }
  return best;
}

/**
 * [p, instante em que p foi ouvida, …] para a volta do trecho `seg`, a cada `step` quadros e no fim (p = L).
 * Se a volta foi interrompida (pausa, saída recriada) continua nos trechos seguintes da mesma volta; posição
 * que não tocou = −1.
 */
export function passHeardMap(segs: ClockSeg[], seg: number, L: number, step = 4800): number[] {
  const s0 = segs[seg];
  const out: number[] = [];
  const at = (p: number): number => {
    const t = lineTimeAt(s0, p);
    // folga de 20 ms: a reta ajustada pode passar um pouco do instante exato da volta seguinte
    if (t < s0.t1 + 20e6) return t;
    for (let j = seg + 1; j < segs.length; j++) {
      const s = segs[j];
      if (startsPass(s, L) && lineFrameAt(s, s.t0) < p - RATE / 2) return -1; // já é a volta seguinte
      const tj = lineTimeAt(s, p);
      if (tj >= s.t0 - 1e6 && tj < s.t1) return tj;
    }
    return -1;
  };
  for (let p = 0; ; p = Math.min(L, p + step)) {
    out.push(p, at(Math.min(p, L - 1e-3)));
    if (p >= L) break;
  }
  return out;
}

/** Volta inteira a partir do registro do relógio (atalho de findPass + passHeardMap). */
export function heardMapFromLog(log: ClockLog, approxStartNs: number, L: number): { heard: number[]; startNs: number } | null {
  const segs = fitClock(log);
  const f = findPass(segs, approxStartNs, L);
  return f ? { heard: passHeardMap(segs, f.seg, L), startNs: f.startNs } : null;
}

/** Loop livre, 1ª camada: a posição p é o instante t0 + p (nada tocava no celular). */
export function freeHeardMap(t0Ns: number, L: number): number[] {
  return [0, t0Ns, L, t0Ns + (L * 1e9) / RATE];
}

export type TakeClock = { startNs: number; frames: number; endNs: number };

/** Quadros da captura por ns (a do amp; nominal se a tomada é curta demais para medir). */
export function takeRate(t: TakeClock): number {
  return t.frames >= RATE / 10 && t.endNs > t.startNs ? t.frames / (t.endNs - t.startNs) : RATE / 1e9;
}

/** Quadro (fracionário) da tomada capturado no instante `ns`. */
export const takeFrameAt = (t: TakeClock, ns: number) => (ns - t.startNs) * takeRate(t);

/**
 * Mapa para o nativo: [p, quadro da tomada, …]. `shiftMs` = atraso + ajuste fino (a amostra que o guitarrista
 * tocou ouvindo p foi capturada `shiftMs` depois). Posição não ouvida → NO_DATA.
 */
export function takeMapFromHeard(heard: number[], shiftMs: number, t: TakeClock): number[] {
  const out: number[] = [];
  for (let k = 0; k + 1 < heard.length; k += 2) {
    const h = heard[k + 1];
    out.push(heard[k], h < 0 ? NO_DATA : takeFrameAt(t, h + shiftMs * 1e6));
  }
  return out;
}

/** Parar no meio da volta: quadro da tomada a partir do qual nada entra (NO_LIMIT = sem parar). */
export const maxTakeFrame = (t: TakeClock, punchNs: number | null) => (punchNs == null ? NO_LIMIT : takeFrameAt(t, punchNs));

/**
 * Loop livre: posição em que o player começa logo depois de fechar o loop, para a volta seguinte continuar no
 * tempo de quem tocou (posição p ouvida ≈ t1 + p). `outLatencyMs` ≈ atraso da saída.
 */
export function freeStartFrame(nowNs: number, t1Ns: number, outLatencyMs: number, L: number): number {
  const f = Math.round(((nowNs - t1Ns) / 1e9 + outLatencyMs / 1000) * RATE);
  return ((f % L) + L) % L;
}

/** Posição ouvida agora pela última âncora do player (`frame` no instante `ns`), dentro do loop. */
export function heardFrameNow(frame: number, ns: number, nowNs: number, playing: boolean, L: number): number {
  if (L <= 0) return 0;
  const f = playing ? frame + ((nowNs - ns) * RATE) / 1e9 : frame;
  return ((f % L) + L) % L;
}
