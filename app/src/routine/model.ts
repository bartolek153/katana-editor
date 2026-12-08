/**
 * Rotina de estudo diária (experimental): 30 min por dia em 3 blocos (técnica, harmonia, vocabulário), num
 * ciclo A → B → C → livre, com um "plano da semana" (tom, posições CAGED, grupo de cordas…). Estrutura do
 * e-book do usuário (assets/ebook_removed.pdf), instruções resumidas com palavras nossas. Lógica pura, testável.
 */

export type DayId = 'A' | 'B' | 'C' | 'D' | 'L';
export type Tool = 'fingering' | 'scale' | 'triads' | 'field' | 'rhythm' | 'penta' | 'modes' | null;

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
  // dia extra (não está no e-book): pentatônica e modos gregos; liga/desliga no plano da semana
  D: {
    title: 'Pentatônica e modos',
    items: [
      { id: 'D1', block: 1, title: 'Os 5 desenhos da pentatônica', minutes: 5, tool: 'penta', metronome: true,
        text: 'A pentatônica nos 5 desenhos, emendando um no outro subindo o braço (o último dedo de um desenho é o primeiro do próximo). Depois desça. Os desenhos da menor e da maior relativa são os mesmos: só muda a tônica.' },
      { id: 'D2', block: 1, title: 'Sequências na pentatônica', minutes: 5, tool: 'penta', metronome: true,
        text: 'Num desenho: grupos de 3 notas (1-2-3, 2-3-4…), depois de 4, subindo e descendo; por fim pulando uma nota. Palhetada alternada e com ligados. Na blues, passe pela blue note sem parar nela.' },
      { id: 'D3', block: 2, title: 'Modo da semana', minutes: 5, tool: 'modes', metronome: false,
        text: 'Toque o modo numa região com a tônica soando (corda solta, drone ou o Looper). A nota característica (laranja) é a que dá a cor do modo: pare nela e ouça a tensão.' },
      { id: 'D4', block: 2, title: 'Modos paralelos', minutes: 5, tool: 'modes', metronome: false,
        text: 'Mesma tônica, modos diferentes, mudando só as notas que trocam. Do mais claro ao mais escuro: lídio, jônio, mixolídio, dórico, eólio, frígio, lócrio. Cada passo abaixa uma nota.' },
      { id: 'D5', block: 3, title: 'Improviso modal', minutes: 10, tool: 'modes', metronome: false,
        text: 'Grave o vamp do modo no Looper do Studio (2 acordes que se repetem) e improvise por cima, mirando a nota característica nos tempos fortes. Termine as frases na tônica.' },
    ],
  },
  L: { title: 'Livre', items: [] },
};

export const ALL_DAYS: DayId[] = ['A', 'B', 'C', 'D', 'L'];
/** Ciclo do e-book (A → B → C → livre), com o dia D (pentatônica e modos) se ligado no plano. */
export const cycleOf = (plan: { dayD: boolean }): DayId[] => (plan.dayD ? ['A', 'B', 'C', 'D', 'L'] : ['A', 'B', 'C', 'L']);
export const CYCLE: DayId[] = ['A', 'B', 'C', 'L'];
export function nextDay(d: DayId, plan: { dayD: boolean } = { dayD: false }): DayId {
  const c = cycleOf(plan);
  const i = c.indexOf(d);
  return i < 0 ? 'A' : c[(i + 1) % c.length];
}

/** Plano da semana: o que muda de uma semana para outra (aumentar a complexidade aos poucos). */
export type WeekPlan = {
  key: number; // 0 = C … 11 = B
  /** Escala da semana (dias A–C). */
  scale: ScaleId;
  /** Modo estudado no dia D. */
  mode: ModeId;
  /** Dia D (pentatônica e modos) no ciclo. */
  dayD: boolean;
  scaleShapes: [Caged, Caged];
  chordShapes: [Caged, Caged];
  stringGroup: number; // 0 = cordas 1-2-3, 1 = 2-3-4, 2 = 3-4-5, 3 = 4-5-6
  twoStrings: number; // 0 = cordas 1-2, 1 = 2-3 …
};
export type Caged = 'C' | 'A' | 'G' | 'E' | 'D';
export const CAGED: Caged[] = ['C', 'A', 'G', 'E', 'D'];

export const DEFAULT_PLAN: WeekPlan = { key: 4, scale: 'maior', mode: 'dorico', dayD: true, scaleShapes: ['E', 'G'], chordShapes: ['C', 'D'], stringGroup: 0, twoStrings: 0 };

/** Ideias de progressão semanal (do e-book, resumidas). */
export const PROGRESSION_TIPS = [
  'Técnica: quando sair perfeito, suba o metrônomo 5 BPM.',
  'Harmonia: troque de tom ou de grupo de cordas.',
  'Vocabulário: licks mais difíceis, músicas mais difíceis de tirar de ouvido.',
];

// ---------------------------------------------------------------- teoria

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const MAJOR = [0, 2, 4, 5, 7, 9, 11];

export type ModeId = 'lidio' | 'jonio' | 'mixolidio' | 'dorico' | 'eolio' | 'frigio' | 'locrio';
export type ScaleId = 'maior' | 'menor' | 'penta-maior' | 'penta-menor' | 'blues' | ModeId;

type ScaleDef = {
  name: string;
  steps: number[];
  /** Escala de 7 notas de onde vêm os acordes/desenhos (pentatônicas usam a maior/menor). */
  parent: 'maior' | 'menor' | ModeId;
  /** Nota característica (intervalo em semitons a partir da tônica) e o nome dela. */
  char?: [number, string];
  /** Vamp de 2–3 graus (índices na escala) para improvisar. */
  vamp?: number[];
  desc?: string;
};

export const MODES: ModeId[] = ['lidio', 'jonio', 'mixolidio', 'dorico', 'eolio', 'frigio', 'locrio'];

export const SCALES: Record<ScaleId, ScaleDef> = {
  maior: { name: 'maior', steps: MAJOR, parent: 'jonio' },
  menor: { name: 'menor natural', steps: [0, 2, 3, 5, 7, 8, 10], parent: 'eolio' },
  'penta-maior': { name: 'pentatônica maior', steps: [0, 2, 4, 7, 9], parent: 'maior' },
  'penta-menor': { name: 'pentatônica menor', steps: [0, 3, 5, 7, 10], parent: 'menor' },
  blues: { name: 'blues', steps: [0, 3, 5, 6, 7, 10], parent: 'menor', char: [6, 'blue note (♭5)'] },
  jonio: { name: 'jônio', steps: MAJOR, parent: 'jonio', char: [11, '7ª maior'], vamp: [0, 3],
    desc: 'É a escala maior. Alegre, resolvido; a 7ª maior puxa para a tônica.' },
  dorico: { name: 'dórico', steps: [0, 2, 3, 5, 7, 9, 10], parent: 'dorico', char: [9, '6ª maior'], vamp: [0, 3],
    desc: 'Menor com a 6ª maior: menos triste, "jazzy"/funk. Vamp clássico: i–IV (Am–D).' },
  frigio: { name: 'frígio', steps: [0, 1, 3, 5, 7, 8, 10], parent: 'frigio', char: [1, '2ª menor'], vamp: [0, 1],
    desc: 'Menor com a 2ª menor: sombrio, flamenco, metal. Vamp: i–♭II.' },
  lidio: { name: 'lídio', steps: [0, 2, 4, 6, 7, 9, 11], parent: 'lidio', char: [6, '4ª aumentada'], vamp: [0, 1],
    desc: 'Maior com a 4ª aumentada: aberto, flutuante, trilha de filme. Vamp: I–II.' },
  mixolidio: { name: 'mixolídio', steps: [0, 2, 4, 5, 7, 9, 10], parent: 'mixolidio', char: [10, '7ª menor'], vamp: [0, 6],
    desc: 'Maior com a 7ª menor: rock, blues, dominante. Vamp: I–♭VII.' },
  eolio: { name: 'eólio', steps: [0, 2, 3, 5, 7, 8, 10], parent: 'eolio', char: [8, '6ª menor'], vamp: [0, 5, 6],
    desc: 'É a menor natural: melancólico. Vamp: i–♭VI–♭VII.' },
  locrio: { name: 'lócrio', steps: [0, 1, 3, 5, 6, 8, 10], parent: 'locrio', char: [6, '5ª diminuta'], vamp: [0, 1],
    desc: 'O mais instável (tônica diminuta). Mais para conhecer do que para usar. Vamp: i°–♭II.' },
};

/** Semitons da tônica da escala maior de onde o modo sai (dórico de D → C maior: 2). */
const MODE_OFFSET: Record<ModeId, number> = { jonio: 0, dorico: 2, frigio: 4, lidio: 5, mixolidio: 7, eolio: 9, locrio: 11 };
const modeOf = (sc: ScaleId): ModeId => {
  const p = SCALES[sc].parent;
  return p === 'maior' ? 'jonio' : p === 'menor' ? 'eolio' : p;
};
/** Tônica da escala maior "mãe" (as 7 notas e os desenhos vêm dela). */
export const parentMajor = (key: number, sc: ScaleId) => (key - MODE_OFFSET[modeOf(sc)] + 12) % 12;
/** A terça da escala é menor? */
export const isMinorScale = (sc: ScaleId) => SCALES[sc].steps.includes(3) && !SCALES[sc].steps.includes(4);

/** Classes de nota (0–11) da escala. */
export function scale(key: number, sc: ScaleId): number[] {
  return SCALES[sc].steps.map((i) => (key + i) % 12);
}

export type Chord = { root: number; quality: 'maj' | 'min' | 'dim'; degree: string; name: string };

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];

/** Campo harmônico (tríades) da escala; pentatônicas/blues usam o da maior/menor. Graus alterados com ♭/♯. */
export function harmonicField(key: number, s: ScaleId): Chord[] {
  const steps = SCALES[modeOf(s)].steps;
  const sc = steps.map((i) => (key + i) % 12);
  return sc.map((root, i) => {
    const third = (sc[(i + 2) % 7] - root + 12) % 12;
    const fifth = (sc[(i + 4) % 7] - root + 12) % 12;
    const quality = third === 4 ? 'maj' : fifth === 6 ? 'dim' : 'min';
    const name = NOTE_NAMES[root] + (quality === 'maj' ? '' : quality === 'min' ? 'm' : '°');
    const d = steps[i] - MAJOR[i];
    const acc = d < 0 ? '♭' : d > 0 ? '♯' : '';
    const num = quality === 'maj' ? ROMAN[i] : ROMAN[i].toLowerCase();
    return { root, quality, degree: acc + num + (quality === 'dim' ? '°' : ''), name };
  });
}

export function keyName(key: number, sc: ScaleId): string {
  return `${NOTE_NAMES[key]} ${SCALES[sc].name}`;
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
    const today: DayId = ALL_DAYS.includes(o.today) ? o.today : 'A';
    const p = o.plan ?? {};
    const shape = (x: unknown, d: Caged): Caged => (CAGED.includes(x as Caged) ? (x as Caged) : d);
    const plan: WeekPlan = {
      key: Number.isInteger(p.key) && p.key >= 0 && p.key < 12 ? p.key : DEFAULT_PLAN.key,
      // arquivo antigo tinha só `minor`
      scale: p.scale in SCALES ? p.scale : p.minor ? 'menor' : 'maior',
      mode: MODES.includes(p.mode) ? p.mode : DEFAULT_PLAN.mode,
      dayD: typeof p.dayD === 'boolean' ? p.dayD : DEFAULT_PLAN.dayD,
      scaleShapes: [shape(p.scaleShapes?.[0], 'E'), shape(p.scaleShapes?.[1], 'G')],
      chordShapes: [shape(p.chordShapes?.[0], 'C'), shape(p.chordShapes?.[1], 'D')],
      stringGroup: Number.isInteger(p.stringGroup) && p.stringGroup >= 0 && p.stringGroup < 4 ? p.stringGroup : 0,
      twoStrings: Number.isInteger(p.twoStrings) && p.twoStrings >= 0 && p.twoStrings < 5 ? p.twoStrings : 0,
    };
    const bpm: Record<string, number> = {};
    for (const [k, v] of Object.entries(o.bpm ?? {})) if (typeof v === 'number' && v >= 30 && v <= 300) bpm[k] = v;
    const log: Session[] = Array.isArray(o.log)
      ? o.log.filter((s: Session) => s && typeof s.date === 'string' && ALL_DAYS.includes(s.day) && typeof s.minutes === 'number')
      : [];
    return { v: 1, today, plan, bpm, log };
  } catch {
    return EMPTY_ROUTINE;
  }
}

/**
 * Região aproximada (casas [de, até]) de uma forma CAGED da escala no braço (0–15). As 5 regiões também são os
 * 5 desenhos da pentatônica. Maior: a partir da casa r
 * da tônica na 6ª corda, E = r−1..r+3, D = r+1..r+5, C = r+3..r+8, A = r+6..r+10, G = r+8..r+12 (sobrepostas,
 * como no sistema). Menor: a forma menor X fica na mesma região da forma maior equivalente da relativa
 * (Em↔G, Am↔C, Dm↔E, Gm↔A, Cm↔D).
 */
export function cagedRegion(key: number, sc: ScaleId, shape: Caged): [number, number] {
  const MAJ: Record<Caged, [number, number]> = { E: [-1, 3], D: [1, 5], C: [3, 8], A: [6, 10], G: [8, 12] };
  const MIN_TO_MAJ: Record<Caged, Caged> = { E: 'G', A: 'C', D: 'E', G: 'A', C: 'D' };
  // menor/pentatônica menor/blues: formas menores; modos: formas da maior "mãe"
  const minor = sc === 'menor' || sc === 'penta-menor' || sc === 'blues' || sc === 'eolio';
  const k = parentMajor(key, sc);
  const [lo, hi] = MAJ[minor ? MIN_TO_MAJ[shape] : shape];
  const r = (k - 4 + 12) % 12; // casa da tônica na 6ª corda (mi)
  // a posição mais grave do braço (pode começar na casa −1 = solta)
  let a = (((r + lo) % 12) + 12) % 12;
  if (a === 11) a = -1;
  return [Math.max(0, a), a + (hi - lo)];
}
