/**
 * Calibração do atraso (tocar junto com o clique ~8 vezes): dados os instantes em que cada clique
 * deveria ser ouvido (pelo relógio comum, `clock.ts`) e os instantes em que as notas foram detectadas na
 * captura USB (mesmo relógio, CLOCK_MONOTONIC), estima o atraso que falta compensar = mediana das
 * diferenças nota − clique, descartando notas perdidas/sobrando e valores fora da curva.
 *
 * O resultado é o que se subtrai do instante da captura antes de perguntar ao relógio qual quadro da
 * música tocava: inclui o atraso do Bluetooth que o Android não informou, o atraso da captura USB e o
 * tempo de reação/costume de quem toca.
 */

export type CalibrationOptions = {
  /** Diferença mínima aceita (ms): nota antes do clique é antecipação; muito antes é outra coisa. */
  minMs?: number;
  /** Diferença máxima aceita (ms): o atraso do Bluetooth passa de 300 ms em alguns fones. */
  maxMs?: number;
  /** Distância máxima da mediana (ms) para não ser descartado (além de 3 × MAD). */
  outlierMs?: number;
  /** Mínimo de pares bons para o resultado valer. */
  minPairs?: number;
};

export type CalibrationResult = {
  /** Atraso estimado (ms), ou null se não houve pares bons suficientes. */
  delayMs: number | null;
  /** Diferenças usadas (ms), na ordem dos cliques. */
  used: number[];
  /** Diferenças descartadas como fora da curva (ms). */
  discarded: number[];
  /** Cliques sem nota dentro da janela. */
  missed: number;
  /** Espalhamento das diferenças usadas (desvio absoluto mediano, ms): < ~10 ms = boa calibração. */
  spreadMs: number | null;
  ok: boolean;
};

export function median(xs: number[]): number {
  if (xs.length === 0) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Para cada clique, pega a primeira nota não usada dentro de [clique + minMs, clique + maxMs]
 * (cliques e notas em ms do mesmo relógio, em qualquer ordem).
 */
export function pairClicksWithNotes(clicksMs: number[], notesMs: number[], minMs: number, maxMs: number): (number | null)[] {
  const clicks = [...clicksMs].sort((a, b) => a - b);
  const notes = [...notesMs].sort((a, b) => a - b);
  const used = new Array(notes.length).fill(false);
  return clicks.map((c) => {
    for (let i = 0; i < notes.length; i++) {
      if (used[i]) continue;
      const d = notes[i] - c;
      if (d < minMs) continue;
      if (d > maxMs) break;
      used[i] = true;
      return d;
    }
    return null;
  });
}

export function estimateDelay(clicksMs: number[], notesMs: number[], opts: CalibrationOptions = {}): CalibrationResult {
  const minMs = opts.minMs ?? -80;
  const maxMs = opts.maxMs ?? 600;
  const outlierMs = opts.outlierMs ?? 30;
  const minPairs = opts.minPairs ?? Math.max(3, Math.ceil(clicksMs.length / 2));

  const pairs = pairClicksWithNotes(clicksMs, notesMs, minMs, maxMs);
  const diffs = pairs.filter((d): d is number => d != null);
  const missed = pairs.length - diffs.length;
  if (diffs.length === 0) return { delayMs: null, used: [], discarded: [], missed, spreadMs: null, ok: false };

  // fora da curva: longe da mediana mais que max(3 × MAD, outlierMs)
  const m0 = median(diffs);
  const mad = median(diffs.map((d) => Math.abs(d - m0)));
  const limit = Math.max(3 * mad, outlierMs);
  const used = diffs.filter((d) => Math.abs(d - m0) <= limit);
  const discarded = diffs.filter((d) => Math.abs(d - m0) > limit);
  const delay = median(used);
  const spread = median(used.map((d) => Math.abs(d - delay)));
  const ok = used.length >= minPairs;
  return { delayMs: ok ? delay : null, used, discarded, missed, spreadMs: spread, ok };
}
