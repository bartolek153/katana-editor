/**
 * Treino de velocidade: o loop A–B começa lento e acelera a cada N voltas até a meta. Lógica pura (testável);
 * o hook fica em src/screens/StudySheet.tsx.
 */
export type TrainerCfg = { start: number; target: number; step: number; every: number }; // velocidades em %

export const DEFAULT_TRAINER: TrainerCfg = { start: 70, target: 100, step: 5, every: 2 };

/** Velocidade (%) depois de `passes` voltas completas. */
export function trainerSpeed(cfg: TrainerCfg, passes: number): number {
  const up = Math.floor(Math.max(0, passes) / Math.max(1, cfg.every)) * cfg.step;
  return cfg.target >= cfg.start ? Math.min(cfg.target, cfg.start + up) : Math.max(cfg.target, cfg.start - up);
}

/** A posição voltou do fim do loop para o começo (uma volta completa) entre duas posições lidas? */
export function isLoopWrap(prevFrame: number, frame: number, loop: { a: number; b: number }): boolean {
  const len = loop.b - loop.a;
  return len > 0 && prevFrame - frame > len / 2 && frame < loop.a + len / 2;
}

/** Limites do player (50–150 %) e do passo. */
export function cleanTrainer(c: TrainerCfg): TrainerCfg {
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(v)));
  return { start: clamp(c.start, 50, 150), target: clamp(c.target, 50, 150), step: clamp(c.step, 1, 25), every: clamp(c.every, 1, 8) };
}
