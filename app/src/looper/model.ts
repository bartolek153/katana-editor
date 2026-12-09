/**
 * Looper de camadas (estilo pedal): modelo da sessão, tamanho do loop, ganhos e desfazer/refazer.
 * Funções puras (testadas com node:test, sem React Native).
 *
 * Uma sessão = pasta `gravacoes/loop_AAAAMMDD_HHMMSS/` com `session.json` (este modelo), as camadas
 * (`layer_<id>.wav`: float 32 estéreo, exatamente `length` quadros) e as tomadas cruas de onde elas foram
 * recortadas (`rec_<n>.wav`, guardadas para refazer o recorte com outro ajuste fino).
 */
import { PatchDump } from '../amp/patch';

export const RATE = 48000;

/** 'bars' = N compassos no BPM (quantizado, com metrônomo/contagem); 'free' = REC abre, REC fecha. */
export type LoopMode = 'bars' | 'free';

export type LoopSettings = {
  mode: LoopMode;
  bpm: number;
  beatsPerBar: number;
  bars: number;
  /** Clique tocando junto com o loop (só no modo compassos). */
  metronome: boolean;
  /** 1 compasso de clique antes da 1ª camada (e antes de gravar com o loop parado). */
  countIn: boolean;
  clickVolume: number;
};

export const DEFAULT_SETTINGS: LoopSettings = {
  mode: 'bars', bpm: 100, beatsPerBar: 4, bars: 4, metronome: true, countIn: true, clickVolume: 0.7,
};

/** De onde a camada saiu: para refazer o recorte com outro ajuste fino (nudge). */
export type LayerSource = {
  /** Tomada crua (nome do arquivo na pasta da sessão). */
  take: string;
  /** Relógio da tomada (o mesmo do player): instante do 1º quadro, quadros e fim. */
  takeStartNs: number;
  takeFrames: number;
  takeEndNs: number;
  /** [posição do loop, instante em que ela foi ouvida (ns; −1 = não tocou), …]. */
  heard: number[];
  /** Atraso da saída usado (ms) e o ajuste fino de ouvido (ms; + = guitarra mais cedo no loop). */
  delayMs: number;
  nudgeMs: number;
  /** Parar no meio da volta: instante (ns, relógio da captura) a partir do qual não entra mais nada. */
  punchNs: number | null;
  /** Saída de áudio (chave de `syncDelays`) e se o atraso era calibrado. */
  output: string;
  outputLabel: string;
  calibrated: boolean;
};

export type LoopLayer = {
  id: string;
  /** Número para o nome ("Camada 3"); não se repete na sessão. */
  n: number;
  /** Arquivo da camada na pasta da sessão. */
  file: string;
  createdAt: number;
  /** 0–1,5 (1 = como saiu do amp). */
  gain: number;
  muted: boolean;
  solo: boolean;
  /** Patch inteiro lido do amp ao começar a camada ("Usar este timbre"). */
  timbre: { name: string; dump: PatchDump } | null;
  src: LayerSource | null;
  peak?: number;
};

export type LoopSession = {
  version: 1;
  /** Nome dado pelo usuário (sem = "Loop dd/mm hh:mm" da pasta). */
  title?: string;
  createdAt: number;
  settings: LoopSettings;
  /** Tamanho do loop em quadros (0 = ainda não gravou a 1ª camada). */
  length: number;
  layers: LoopLayer[];
  /** Pilha do refazer (a última desfeita no fim). */
  redo: LoopLayer[];
  nextN: number;
  /** Próximo número de tomada crua (rec_<n>.wav). */
  nextRec: number;
};

export function newSession(settings: LoopSettings = DEFAULT_SETTINGS, now = Date.now()): LoopSession {
  return { version: 1, createdAt: now, settings: { ...settings }, length: 0, layers: [], redo: [], nextN: 1, nextRec: 1 };
}

/** Quadros de uma batida. */
export const beatPeriod = (bpm: number) => (RATE * 60) / bpm;

/**
 * Tamanho do loop (quadros) em N compassos. Arredonda para baixo: a batida 1 do compasso seguinte nunca cai
 * dentro do loop (senão o clique soaria duas vezes na emenda).
 */
export function loopFrames(s: Pick<LoopSettings, 'bpm' | 'beatsPerBar' | 'bars'>): number {
  return Math.floor(s.bars * s.beatsPerBar * beatPeriod(s.bpm) + 1e-6);
}

/** Contagem: 1 compasso. */
export function countInFrames(s: Pick<LoopSettings, 'bpm' | 'beatsPerBar'>): number {
  return Math.floor(s.beatsPerBar * beatPeriod(s.bpm) + 1e-6);
}

/**
 * Onde o player começa para a contagem de 1 compasso terminar na emenda: na batida 1 do último compasso
 * (arredondada para baixo, para o 1º clique não ficar meio quadro antes do começo e se perder). Loop de 1
 * compasso: a contagem é uma volta inteira (começa no 0).
 */
export function countInStart(s: Pick<LoopSettings, 'bpm' | 'beatsPerBar' | 'bars'>): number {
  return Math.max(0, Math.floor((s.bars - 1) * s.beatsPerBar * beatPeriod(s.bpm) + 1e-6));
}

/** Loop livre: entre o REC que abre e o que fecha (mínimo 0,5 s). */
export function freeLoopFrames(t0Ns: number, t1Ns: number): number {
  return Math.max(RATE / 2, Math.round(((t1Ns - t0Ns) * RATE) / 1e9));
}

/** Compasso e batida (1-based) da posição `frame` do loop no modo compassos. */
export function barBeat(frame: number, s: Pick<LoopSettings, 'bpm' | 'beatsPerBar'>): { bar: number; beat: number } {
  const b = Math.max(0, Math.floor(frame / beatPeriod(s.bpm) + 1e-9));
  return { bar: Math.floor(b / s.beatsPerBar) + 1, beat: (b % s.beatsPerBar) + 1 };
}

export const clampSettings = (s: LoopSettings): LoopSettings => ({
  ...s,
  bpm: Math.round(Math.min(300, Math.max(30, s.bpm))),
  beatsPerBar: Math.round(Math.min(12, Math.max(1, s.beatsPerBar))),
  bars: Math.round(Math.min(64, Math.max(1, s.bars))),
  clickVolume: Math.min(1, Math.max(0, s.clickVolume)),
});

/** Ganho efetivo de cada camada: mudo = 0; com alguma em solo, só as em solo tocam. */
export function effectiveGains(layers: Pick<LoopLayer, 'gain' | 'muted' | 'solo'>[]): number[] {
  const anySolo = layers.some((l) => l.solo && !l.muted);
  return layers.map((l) => (l.muted || (anySolo && !l.solo) ? 0 : l.gain));
}

export const layerName = (l: Pick<LoopLayer, 'n'>) => `Camada ${l.n}`;

/** Camada nova: vai para o topo; o refazer some (os arquivos de lá podem ser apagados). */
export function addLayer(s: LoopSession, l: LoopLayer): { session: LoopSession; dropped: LoopLayer[] } {
  return {
    session: { ...s, layers: [...s.layers, l], redo: [], nextN: Math.max(s.nextN, l.n + 1) },
    dropped: s.redo,
  };
}

/** Desfaz a última camada (vai para o refazer). */
export function undoLayer(s: LoopSession): { session: LoopSession; layer: LoopLayer | null } {
  const l = s.layers[s.layers.length - 1];
  if (!l) return { session: s, layer: null };
  return { session: { ...s, layers: s.layers.slice(0, -1), redo: [...s.redo, l] }, layer: l };
}

export function redoLayer(s: LoopSession): { session: LoopSession; layer: LoopLayer | null } {
  const l = s.redo[s.redo.length - 1];
  if (!l) return { session: s, layer: null };
  return { session: { ...s, layers: [...s.layers, l], redo: s.redo.slice(0, -1) }, layer: l };
}

/** Apaga uma camada qualquer (sem refazer). */
export function removeLayer(s: LoopSession, id: string): { session: LoopSession; dropped: LoopLayer[] } {
  const l = s.layers.find((x) => x.id === id);
  return { session: { ...s, layers: s.layers.filter((x) => x.id !== id) }, dropped: l ? [l] : [] };
}

export function updateLayer(s: LoopSession, id: string, patch: Partial<LoopLayer>): LoopSession {
  return { ...s, layers: s.layers.map((l) => (l.id === id ? { ...l, ...patch } : l)) };
}

/**
 * Arquivos que podem ser apagados depois de tirar `dropped` da sessão: as camadas e as tomadas cruas que
 * nenhuma camada restante (nem do refazer) usa.
 */
export function filesToDelete(s: LoopSession, dropped: LoopLayer[]): string[] {
  const keep = new Set<string>();
  for (const l of [...s.layers, ...s.redo]) {
    keep.add(l.file);
    if (l.src) keep.add(l.src.take);
  }
  const out = new Set<string>();
  for (const l of dropped) {
    if (!keep.has(l.file)) out.add(l.file);
    if (l.src && !keep.has(l.src.take)) out.add(l.src.take);
  }
  return [...out];
}

const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

function parseLayer(v: unknown): LoopLayer | null {
  const o = v as Partial<LoopLayer> | null;
  if (!o || typeof o.id !== 'string' || typeof o.file !== 'string' || !/^[\w.-]+\.wav$/.test(o.file)) return null;
  return {
    id: o.id, n: num(o.n, 1), file: o.file, createdAt: num(o.createdAt, 0), gain: Math.min(1.5, Math.max(0, num(o.gain, 1))),
    muted: !!o.muted, solo: !!o.solo, timbre: o.timbre && typeof o.timbre === 'object' ? o.timbre : null,
    src: o.src && typeof o.src === 'object' && typeof o.src.take === 'string' && Array.isArray(o.src.heard) ? o.src : null,
    ...(typeof o.peak === 'number' ? { peak: o.peak } : {}),
  };
}

/** Texto do session.json → sessão (camadas inválidas ficam de fora). Lança se não for uma sessão. */
export function parseSession(text: string): LoopSession {
  const o = JSON.parse(text) as Partial<LoopSession>;
  if (!o || o.version !== 1) throw new Error('session.json desconhecido');
  const st = { ...DEFAULT_SETTINGS, ...(o.settings ?? {}) };
  const layers = (Array.isArray(o.layers) ? o.layers : []).map(parseLayer).filter((l): l is LoopLayer => !!l);
  const redo = (Array.isArray(o.redo) ? o.redo : []).map(parseLayer).filter((l): l is LoopLayer => !!l);
  const maxN = Math.max(0, ...layers.map((l) => l.n), ...redo.map((l) => l.n));
  return {
    ...(typeof o.title === 'string' && o.title.trim() ? { title: o.title.trim() } : {}),
    version: 1, createdAt: num(o.createdAt, 0), settings: clampSettings({ ...st, mode: st.mode === 'free' ? 'free' : 'bars' }),
    length: Math.max(0, Math.round(num(o.length, 0))), layers, redo, nextN: Math.max(num(o.nextN, 1), maxN + 1),
    nextRec: Math.max(1, num(o.nextRec, 1)),
  };
}

/** "loop_20261208_153012" → "Loop 08/12 15:30". */
export function sessionTitle(dirOrName: string, title?: string | null): string {
  if (title?.trim()) return title.trim();
  const m = /loop_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})/.exec(dirOrName);
  return m ? `Loop ${m[3]}/${m[2]} ${m[4]}:${m[5]}` : dirOrName.split('/').pop() ?? dirOrName;
}

/** Duração legível de N quadros: "4,8 s" / "1:02". */
export function fmtLen(frames: number): string {
  const s = frames / RATE;
  if (s < 60) return `${s.toFixed(1).replace('.', ',')} s`;
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s - m * 60)).padStart(2, '0')}`;
}
