/**
 * Leituras simuladas para a demonstração do afinador (sem amp): alguém afinando corda por corda.
 * Cada corda: palhetada começa desafinada (±35 cents), a tarraxa leva ao ponto com um pequeno
 * passa-e-volta, tremor de ~0,5 cent, ataque um pouco agudo; depois silêncio e a próxima corda.
 * Não processa áudio: o motor de verdade está em app/native/tuner (C).
 */
import { A4_DEFAULT, midiToHz, noteName, TunerReading, Tuning } from './notes';

const PLUCK_S = 3.6;
const GAP_S = 0.7;
const CYCLE_S = PLUCK_S + GAP_S;
/** notas usadas no modo cromático: cordas soltas da afinação padrão */
const CHROMATIC_NOTES = [40, 45, 50, 55, 59, 64];

/** Pseudoaleatório determinístico em [−1, 1] a partir de um inteiro. */
function hash(n: number): number {
  let x = (n * 2654435761) >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 2246822507) >>> 0;
  x ^= x >>> 13;
  return (x / 4294967295) * 2 - 1;
}

export function simulateReading(tSec: number, tuning: Tuning, a4 = A4_DEFAULT): TunerReading {
  const notes = tuning.strings.length ? tuning.strings : CHROMATIC_NOTES;
  const k = Math.floor(tSec / CYCLE_S);
  const tt = tSec - k * CYCLE_S;
  const target = notes[k % notes.length];
  const start = 35 * hash(k + 1); // desafinação inicial
  if (tt >= PLUCK_S) return { hz: 0, note: '', cents: 0, confidence: 0, active: false };
  // tarraxa: aproxima do alvo em ~1,6 s com leve passagem do ponto (resposta subamortecida)
  const p = Math.min(tt / 1.6, 1);
  const settle = 1 - Math.exp(-4 * p) * Math.cos(5 * p);
  const resid = 1.2 * hash(k + 101); // termina perto, não exato
  let cents = start + (resid - start) * (tt < 0.5 ? 0 : Math.min(settle * (tt - 0.5) / 1.1, 1));
  cents += 6 * Math.exp(-tt / 0.08); // ataque agudo
  cents += 0.5 * Math.sin(tt * 23.1 + k) + 0.3 * Math.sin(tt * 57.7); // tremor
  const midi = target + cents / 100;
  const near = Math.round(midi);
  const confidence = Math.max(0.5, 0.98 - 0.25 * (tt / PLUCK_S) ** 2);
  return {
    hz: midiToHz(midi, a4),
    note: noteName(near),
    cents: (midi - near) * 100,
    confidence,
    active: tt > 0.09, // primeira leitura confirmada ~90 ms depois da palhetada
  };
}
