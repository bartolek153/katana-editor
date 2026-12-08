/**
 * Rotina de estudo diária (experimental): 30 min por dia em 3 blocos (técnica, harmonia, vocabulário), num
 * ciclo A → B → C → livre, com um "plano da semana" (tom, posições CAGED, grupo de cordas…). Estrutura do
 * e-book do usuário (assets/ebook_removed.pdf), instruções resumidas com palavras nossas. Lógica pura, testável.
 */

export type DayId = 'A' | 'B' | 'C' | 'L';
export type Tool = 'fingering' | 'scale' | 'triads' | 'field' | 'rhythm' | null;

export type Item = {
  id: string;
  block: 1 | 2 | 3;
  title: string;
  minutes: number;
  text: string;
  /** Ferramenta mostrada junto (digitação sorteada, braço com a escala, tríades, campo harmônico, divisões). */
  tool: Tool;
  /** Exercício com metrônomo (o BPM fica guardado por exercício). */
  metronome: boolean;
};

export const BLOCKS = { 1: 'Técnica e precisão', 2: 'Harmonia e braço', 3: 'Linguagem e vocabulário' } as const;

export const DAYS: Record<DayId, { title: string; items: Item[] }> = {
  A: {
    title: 'Posições: escalas e tríades',
    items: [
      { id: 'A1', block: 1, title: 'Aquecimento cromático', minutes: 5, tool: 'fingering', metronome: true,
        text: 'Duas sequências de dedos sorteadas (1 indicador … 4 mínimo), subindo e descendo pelas cordas. Primeiro com palhetada alternada, depois com ligados de dois em dois. Som limpo antes de velocidade.' },
      { id: 'A2', block: 1, title: 'Escala da semana em 2 posições', minutes: 5, tool: 'scale', metronome: true,
        text: 'A escala da semana nas duas posições CAGED vizinhas escolhidas, com palhetada alternada e com ligados. Sempre com metrônomo.' },
      { id: 'A3', block: 2, title: 'Tríades no grupo de cordas', minutes: 5, tool: 'triads', metronome: false,
        text: 'Um acorde só, num grupo de 3 cordas: toque as 3 inversões da tríade subindo o braço.' },
      { id: 'A4', block: 2, title: 'Progressão com tríades', minutes: 5, tool: 'field', metronome: true,
        text: 'Monte uma progressão de 4 acordes do campo harmônico da semana e toque só com tríades do grupo de cordas, escolhendo a inversão mais próxima da anterior.' },
      { id: 'A5', block: 3, title: 'Improvisação dirigida', minutes: 10, tool: 'scale', metronome: false,
        text: 'Com uma backing track no tom da semana (Studio → Músicas), crie frases nas duas posições do bloco 1. Misture frases lineares (notas vizinhas) e não lineares (saltos, mudanças de direção, notas repetidas).' },
    ],
  },
  B: {
    title: 'Conexão e ritmo',
    items: [
      { id: 'B1', block: 1, title: 'Troca de acordes no ritmo', minutes: 5, tool: 'field', metronome: true,
        text: 'Dois acordes do tom da semana, num padrão rítmico fixo, trocando limpo e rápido. Use as formas CAGED que você menos domina.' },
      { id: 'B2', block: 1, title: 'Divisões rítmicas na escala', minutes: 10, tool: 'rhythm', metronome: true,
        text: 'Nas duas posições da escala, com o metrônomo parado no mesmo BPM: 1 nota por tempo, depois 2, 3 e 4, passando de uma posição para a outra. Palhetada alternada e ligados.' },
      { id: 'B3', block: 2, title: 'Campo harmônico numa região', minutes: 5, tool: 'field', metronome: false,
        text: 'Todos os acordes do campo (I ii iii IV V vi vii°) numa mesma região do braço, indo de um ao outro pela forma CAGED mais próxima.' },
      { id: 'B4', block: 3, title: 'Rearranjo de uma música', minutes: 10, tool: null, metronome: false,
        text: 'Pegue a progressão de uma música que você conhece e toque em outras regiões do braço, com outras formas CAGED e inversões.' },
    ],
  },
  C: {
    title: 'Expressão, visualização e ouvido',
    items: [
      { id: 'C1', block: 1, title: 'Bends no alvo', minutes: 5, tool: null, metronome: false,
        text: 'Bends com todos os dedos chegando exatamente na nota-alvo (ex.: um tom). Confira a afinação do alvo no afinador do Studio.' },
      { id: 'C2', block: 1, title: 'Vibrato com os 4 dedos', minutes: 5, tool: null, metronome: true,
        text: 'Notas longas com vibrato controlado, igual em qualquer dedo. Vibrato no tempo do metrônomo ajuda a regular.' },
      { id: 'C3', block: 2, title: 'Escala e terças em 2 cordas', minutes: 5, tool: 'scale', metronome: true,
        text: 'A escala da semana só em duas cordas, andando pelo braço; depois cada nota seguida da sua terça. Treina a visão horizontal.' },
      { id: 'C4', block: 2, title: 'Melodia em 2 cordas', minutes: 5, tool: null, metronome: false,
        text: 'Crie uma melodia simples de 4 ou 8 compassos usando só duas cordas.' },
      { id: 'C5', block: 3, title: 'Tirar de ouvido', minutes: 5, tool: null, metronome: false,
        text: 'Tire um trecho de música, comercial ou solo só ouvindo, sem tablatura nem vídeo-aula.' },
      { id: 'C6', block: 3, title: 'Composição com restrição', minutes: 5, tool: null, metronome: false,
        text: 'Um riff ou peça curta usando só o que você praticou hoje (bends, escala em duas cordas…). Grave no Studio.' },
    ],
  },
  L: { title: 'Livre', items: [] },
};

export const CYCLE: DayId[] = ['A', 'B', 'C', 'L'];
export const nextDay = (d: DayId): DayId => CYCLE[(CYCLE.indexOf(d) + 1) % CYCLE.length];

/** Plano da semana: o que muda de uma semana para outra (aumentar a complexidade aos poucos). */
export type WeekPlan = {
  key: number; // 0 = C … 11 = B
  minor: boolean;
  scaleShapes: [Caged, Caged];
  chordShapes: [Caged, Caged];
  stringGroup: number; // 0 = cordas 1-2-3, 1 = 2-3-4, 2 = 3-4-5, 3 = 4-5-6
  twoStrings: number; // 0 = cordas 1-2, 1 = 2-3 …
};
export type Caged = 'C' | 'A' | 'G' | 'E' | 'D';
export const CAGED: Caged[] = ['C', 'A', 'G', 'E', 'D'];

export const DEFAULT_PLAN: WeekPlan = { key: 4, minor: false, scaleShapes: ['E', 'G'], chordShapes: ['C', 'D'], stringGroup: 0, twoStrings: 0 };

/** Ideias de progressão semanal (do e-book, resumidas). */
export const PROGRESSION_TIPS = [
  'Técnica: quando sair perfeito, suba o metrônomo 5 BPM.',
  'Harmonia: troque de tom ou de grupo de cordas.',
  'Vocabulário: licks mais difíceis, músicas mais difíceis de tirar de ouvido.',
];

// ---------------------------------------------------------------- teoria

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const MINOR = [0, 2, 3, 5, 7, 8, 10];

/** Classes de nota (0–11) da escala. */
export function scale(key: number, minor: boolean): number[] {
  return (minor ? MINOR : MAJOR).map((i) => (key + i) % 12);
}

export type Chord = { root: number; quality: 'maj' | 'min' | 'dim'; degree: string; name: string };

/** Campo harmônico (tríades) do tom. */
export function harmonicField(key: number, minor: boolean): Chord[] {
  const sc = scale(key, minor);
  const degreesMaj = ['I', 'ii', 'iii', 'IV', 'V', 'vi', 'vii°'];
  const degreesMin = ['i', 'ii°', 'III', 'iv', 'v', 'VI', 'VII'];
  return sc.map((root, i) => {
    const third = (sc[(i + 2) % 7] - root + 12) % 12;
    const fifth = (sc[(i + 4) % 7] - root + 12) % 12;
    const quality = third === 4 ? 'maj' : fifth === 6 ? 'dim' : 'min';
    const name = NOTE_NAMES[root] + (quality === 'maj' ? '' : quality === 'min' ? 'm' : '°');
    return { root, quality, degree: (minor ? degreesMin : degreesMaj)[i], name };
  });
}

export function keyName(key: number, minor: boolean): string {
  return `${NOTE_NAMES[key]} ${minor ? 'menor' : 'maior'}`;
}

/** Cordas soltas (afinação padrão), da 1ª (mi agudo) à 6ª, em MIDI. */
export const STRINGS = [64, 59, 55, 50, 45, 40];

/** Casas (0..maxFret) da corda s (0 = 1ª) onde soa a classe de nota pc. */
export function fretsOf(s: number, pc: number, maxFret = 15): number[] {
  const out: number[] = [];
  for (let f = 0; f <= maxFret; f++) if ((STRINGS[s] + f) % 12 === pc) out.push(f);
  return out;
}

export type Voicing = { inversion: 0 | 1 | 2; frets: number[] /* por corda do grupo, da mais aguda */ };

/**
 * As 3 inversões de uma tríade num grupo de 3 cordas vizinhas (g = 0 → cordas 1-2-3), cada uma em todas as
 * regiões do braço até a casa 15 (abertura de no máximo 4 casas). Ordem da corda grave para a aguda:
 * fundamental = R 3 5, 1ª inversão = 3 5 R, 2ª inversão = 5 R 3.
 */
export function triadVoicings(c: Chord, g: number, maxFret = 15): Voicing[] {
  const third = (c.root + (c.quality === 'maj' ? 4 : 3)) % 12;
  const fifth = (c.root + (c.quality === 'dim' ? 6 : 7)) % 12;
  const orders: [number, number, number][] = [[c.root, third, fifth], [third, fifth, c.root], [fifth, c.root, third]];
  const strs = [g + 2, g + 1, g]; // grave → aguda
  const out: Voicing[] = [];
  orders.forEach((notes, inv) => {
    const cand = strs.map((s, i) => fretsOf(s, notes[i], maxFret));
    for (const a of cand[0])
      for (const b of cand[1])
        for (const d of cand[2]) {
          const fs = [a, b, d];
          if (Math.max(...fs) - Math.min(...fs) <= 4) out.push({ inversion: inv as 0 | 1 | 2, frets: [d, b, a] });
        }
  });
  return out.sort((x, y) => Math.min(...x.frets) - Math.min(...y.frets));
}

/** As 24 sequências de dedos (permutações de 1 2 3 4), na ordem do e-book. */
export const FINGERINGS: string[] = (() => {
  const out: string[] = [];
  const perm = (pre: number[], rest: number[]) => {
    if (!rest.length) out.push(pre.join(' '));
    rest.forEach((x, i) => perm([...pre, x], [...rest.slice(0, i), ...rest.slice(i + 1)]));
  };
  perm([], [1, 2, 3, 4]);
  return out;
})();

/** Duas sequências diferentes sorteadas. */
export function drawFingerings(rnd: () => number = Math.random): [string, string] {
  const a = Math.floor(rnd() * 24);
  let b = Math.floor(rnd() * 23);
  if (b >= a) b++;
  return [FINGERINGS[a], FINGERINGS[b]];
}

// ---------------------------------------------------------------- progresso

export type Session = { date: string; day: DayId; minutes: number; done: string[] };
export type RoutineState = { v: 1; today: DayId; plan: WeekPlan; bpm: Record<string, number>; log: Session[] };

export const EMPTY_ROUTINE: RoutineState = { v: 1, today: 'A', plan: DEFAULT_PLAN, bpm: {}, log: [] };

export function localDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Dias seguidos com sessão até hoje (ou até ontem, se hoje ainda não teve). */
export function streak(log: Session[], now = Date.now()): number {
  const days = new Set(log.map((s) => s.date));
  let n = 0;
  let t = now;
  if (!days.has(localDate(t))) t -= 86400e3;
  while (days.has(localDate(t))) {
    n++;
    t -= 86400e3;
  }
  return n;
}

/** Sessões nos últimos 7 dias (o e-book pede 5 a 6 por semana). */
export function sessionsThisWeek(log: Session[], now = Date.now()): number {
  const from = localDate(now - 6 * 86400e3);
  return new Set(log.filter((s) => s.date >= from).map((s) => s.date)).size;
}

export function parseRoutine(text: string | null): RoutineState {
  try {
    const o = text ? JSON.parse(text) : null;
    if (!o || o.v !== 1) return EMPTY_ROUTINE;
    const today: DayId = CYCLE.includes(o.today) ? o.today : 'A';
    const p = o.plan ?? {};
    const shape = (x: unknown, d: Caged): Caged => (CAGED.includes(x as Caged) ? (x as Caged) : d);
    const plan: WeekPlan = {
      key: Number.isInteger(p.key) && p.key >= 0 && p.key < 12 ? p.key : DEFAULT_PLAN.key,
      minor: !!p.minor,
      scaleShapes: [shape(p.scaleShapes?.[0], 'E'), shape(p.scaleShapes?.[1], 'G')],
      chordShapes: [shape(p.chordShapes?.[0], 'C'), shape(p.chordShapes?.[1], 'D')],
      stringGroup: Number.isInteger(p.stringGroup) && p.stringGroup >= 0 && p.stringGroup < 4 ? p.stringGroup : 0,
      twoStrings: Number.isInteger(p.twoStrings) && p.twoStrings >= 0 && p.twoStrings < 5 ? p.twoStrings : 0,
    };
    const bpm: Record<string, number> = {};
    for (const [k, v] of Object.entries(o.bpm ?? {})) if (typeof v === 'number' && v >= 30 && v <= 300) bpm[k] = v;
    const log: Session[] = Array.isArray(o.log)
      ? o.log.filter((s: Session) => s && typeof s.date === 'string' && CYCLE.includes(s.day) && typeof s.minutes === 'number')
      : [];
    return { v: 1, today, plan, bpm, log };
  } catch {
    return EMPTY_ROUTINE;
  }
}

/**
 * Região aproximada (casas [de, até]) de uma forma CAGED da escala no braço (0–15). Maior: a partir da casa r
 * da tônica na 6ª corda, E = r−1..r+3, D = r+1..r+5, C = r+3..r+8, A = r+6..r+10, G = r+8..r+12 (sobrepostas,
 * como no sistema). Menor: a forma menor X fica na mesma região da forma maior equivalente da relativa
 * (Em↔G, Am↔C, Dm↔E, Gm↔A, Cm↔D).
 */
export function cagedRegion(key: number, minor: boolean, shape: Caged): [number, number] {
  const MAJ: Record<Caged, [number, number]> = { E: [-1, 3], D: [1, 5], C: [3, 8], A: [6, 10], G: [8, 12] };
  const MIN_TO_MAJ: Record<Caged, Caged> = { E: 'G', A: 'C', D: 'E', G: 'A', C: 'D' };
  const k = minor ? (key + 3) % 12 : key;
  const [lo, hi] = MAJ[minor ? MIN_TO_MAJ[shape] : shape];
  const r = (k - 4 + 12) % 12; // casa da tônica na 6ª corda (mi)
  // a posição mais grave do braço (pode começar na casa −1 = solta)
  let a = (((r + lo) % 12) + 12) % 12;
  if (a === 11) a = -1;
  return [Math.max(0, a), a + (hi - lo)];
}
