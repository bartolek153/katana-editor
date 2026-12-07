/**
 * Afinador: notas, afinações e leitura vinda do motor nativo (app/native/tuner, em C).
 * O motor roda junto com a captura USB e manda ~31 leituras/s; aqui fica só o que a tela precisa
 * (nome da nota, corda mais próxima, lista de afinações) — sem processar áudio no JS.
 */

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

export const A4_MIN = 430;
export const A4_MAX = 450;
export const A4_DEFAULT = 440;

/** Leitura do afinador (o que o componente Tuner recebe). */
export type TunerReading = {
  /** frequência suavizada (Hz); 0 = nunca houve leitura */
  hz: number;
  /** nota mais próxima, ex. "E2", "C#4"; '' sem leitura */
  note: string;
  /** desvio da nota em cents (−50..+50) */
  cents: number;
  /** 0..1 */
  confidence: number;
  /** há nota sendo lida agora (falso = silêncio; os outros campos guardam a última) */
  active: boolean;
};

export const SILENT: TunerReading = { hz: 0, note: '', cents: 0, confidence: 0, active: false };

/** Resultado do motor em C (tuner_result_t), como o módulo nativo deve mandar no evento. */
export type NativeTunerResult = {
  active: boolean | number;
  hz: number;
  midi: number;
  cents: number;
  confidence: number;
  level_db?: number;
};

export function hzToMidi(hz: number, a4 = A4_DEFAULT): number {
  return 69 + 12 * Math.log2(hz / a4);
}

export function midiToHz(midi: number, a4 = A4_DEFAULT): number {
  return a4 * 2 ** ((midi - 69) / 12);
}

/** "E2", "C#4"… (sustenidos, como a BOSS); '' fora da faixa MIDI. */
export function noteName(midi: number): string {
  if (!Number.isInteger(midi) || midi < 0 || midi > 127) return '';
  return NOTE_NAMES[midi % 12] + String(Math.floor(midi / 12) - 1);
}

/** Separa "C#4" em { letter: 'C', sharp: true, octave: 4 } para desenhar. */
export function splitNote(note: string): { letter: string; sharp: boolean; octave: string } {
  const m = /^([A-G])(#?)(-?\d+)$/.exec(note);
  if (!m) return { letter: note, sharp: false, octave: '' };
  return { letter: m[1], sharp: m[2] === '#', octave: m[3] };
}

/** Nota mais próxima e desvio em cents para uma frequência (sem histerese: a do motor fica em C). */
export function nearestNote(hz: number, a4 = A4_DEFAULT): { midi: number; note: string; cents: number } {
  const m = hzToMidi(hz, a4);
  const midi = Math.round(m);
  return { midi, note: noteName(midi), cents: (m - midi) * 100 };
}

export function fromNative(r: NativeTunerResult): TunerReading {
  return {
    hz: r.hz,
    note: r.midi >= 0 ? noteName(r.midi) : '',
    cents: r.cents,
    confidence: r.confidence,
    active: !!r.active && r.midi >= 0,
  };
}

/** Afinação: cordas da mais grave (6ª) para a mais aguda (1ª), em notas MIDI. */
export type Tuning = { id: string; name: string; strings: number[] };

export const CHROMATIC: Tuning = { id: 'chromatic', name: 'Cromático', strings: [] };

export const TUNINGS: Tuning[] = [
  CHROMATIC,
  { id: 'standard', name: 'Padrão (E)', strings: [40, 45, 50, 55, 59, 64] },
  { id: 'drop-d', name: 'Drop D', strings: [38, 45, 50, 55, 59, 64] },
  { id: 'eb', name: 'Meio tom abaixo (Eb)', strings: [39, 44, 49, 54, 58, 63] },
  { id: 'd', name: 'Um tom abaixo (D)', strings: [38, 43, 48, 53, 57, 62] },
  { id: 'drop-c-sharp', name: 'Drop C#', strings: [37, 44, 49, 54, 58, 63] },
  { id: 'drop-c', name: 'Drop C', strings: [36, 43, 48, 53, 57, 62] },
  { id: 'dadgad', name: 'DADGAD', strings: [38, 45, 50, 55, 57, 62] },
  { id: 'open-g', name: 'Open G', strings: [38, 43, 50, 55, 59, 62] },
  { id: 'open-d', name: 'Open D', strings: [38, 45, 50, 54, 57, 62] },
  { id: 'open-e', name: 'Open E', strings: [40, 47, 52, 56, 59, 64] },
];

export function tuningById(id: string): Tuning {
  return TUNINGS.find((t) => t.id === id) ?? CHROMATIC;
}

/**
 * Frequência mais baixa que o motor deve procurar nesta afinação (fmin do tuner_config_t; trocar de
 * afinação = tuner_init de novo): 4 semitons abaixo da corda mais grave. Sem isso, um power chord
 * (tônica + quinta) lê a periodicidade comum uma oitava abaixo da tônica (A5 → A1).
 */
export function tuningFmin(t: Tuning, a4 = A4_DEFAULT): number {
  if (!t.strings.length) return 50;
  return Math.max(40, midiToHz(Math.min(...t.strings) - 4, a4));
}

/**
 * Corda mais próxima de uma frequência (índice em t.strings, 0 = 6ª corda) e desvio em cents em
 * relação a ela; null no cromático ou sem frequência.
 */
export function nearestString(hz: number, t: Tuning, a4 = A4_DEFAULT): { index: number; midi: number; cents: number } | null {
  if (!t.strings.length || !(hz > 0)) return null;
  const m = hzToMidi(hz, a4);
  let best = 0;
  t.strings.forEach((s, i) => {
    if (Math.abs(m - s) < Math.abs(m - t.strings[best])) best = i;
  });
  return { index: best, midi: t.strings[best], cents: (m - t.strings[best]) * 100 };
}

/** Número da corda como o violonista fala (6ª = mais grave). */
export function stringNumber(index: number, t: Tuning): number {
  return t.strings.length - index;
}

/** Zona verde do afinador (cents). */
export const IN_TUNE_CENTS = 3;

export type TuneState = 'none' | 'ok' | 'flat' | 'sharp';

export function tuneState(r: TunerReading, cents = r.cents): TuneState {
  if (!r.active) return 'none';
  if (Math.abs(cents) <= IN_TUNE_CENTS) return 'ok';
  return cents < 0 ? 'flat' : 'sharp';
}
