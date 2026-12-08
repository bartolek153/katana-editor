/**
 * Biblioteca de músicas (backing tracks) no celular. Só a lógica pura (testável); o arquivo JSON fica
 * em musicStore.ts e os áudios no módulo nativo (files/music/<file>).
 */

import { PatchDump, isCompleteDump } from '../amp/patch';

export type Song = {
  id: string;
  /** Nome do arquivo em files/music (chave no módulo nativo). */
  file: string;
  title: string;
  artist: string | null;
  album: string | null;
  durationMs: number | null;
  /** Nome original do arquivo (do seletor / Compartilhar). */
  sourceName: string;
  bytes: number;
  mime: string | null;
  added: number; // ms
  /** Ajustes lembrados por música (opcionais). */
  bpm?: number | null;
  /** Quadro (48 kHz) de uma batida 1, para o clique cair no tempo da música. */
  beatFrame?: number | null;
  loop?: { a: number; b: number } | null; // quadros
  /** Faixa de andamento achada na análise (min ≠ max: a música muda de andamento). null = não analisada. */
  tempoRange?: { min: number; max: number } | null;
  /** Timbre lembrado: vai para o amp (som atual, sem gravar em canal) ao carregar a música. */
  timbre?: { name: string; dump: PatchDump } | null;
};

export type MusicLibrary = { v: 1; songs: Song[] };

export const EMPTY_LIBRARY: MusicLibrary = { v: 1, songs: [] };

/** O que o módulo nativo devolve ao importar (ImportedAudio). */
export type ImportInfo = {
  file: string;
  sourceName: string;
  mime: string | null;
  bytes: number;
  title: string | null;
  artist: string | null;
  album: string | null;
  durationMs: number | null;
};

export const AUDIO_EXTENSIONS = ['mp3', 'm4a', 'aac', 'mp4', 'ogg', 'oga', 'opus', 'flac', 'wav', 'webm', 'mka', '3gp', 'amr'];

/** Tipos para o seletor de arquivos (áudio + vídeo, do qual só o áudio é usado). */
export const PICKER_TYPES = ['audio/*', 'video/mp4', 'video/webm', 'application/ogg', 'application/octet-stream'];

export function newSongId(now = Date.now()): string {
  return now.toString(36) + Math.random().toString(36).slice(2, 7);
}

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const strOrNull = (x: unknown) => (typeof x === 'string' && x.trim() ? x : null);

/** Lê o JSON salvo; o que estiver estragado é descartado (sem derrubar o resto). */
export function parseMusicLibrary(text: string | null): MusicLibrary {
  if (!text) return EMPTY_LIBRARY;
  try {
    const d = JSON.parse(text);
    if (!Array.isArray(d?.songs)) return EMPTY_LIBRARY;
    const songs: Song[] = [];
    for (const s of d.songs) {
      if (!s || typeof s.id !== 'string' || typeof s.file !== 'string' || !s.file || typeof s.title !== 'string') continue;
      const loop = s.loop && isNum(s.loop.a) && isNum(s.loop.b) && s.loop.b > s.loop.a ? { a: s.loop.a, b: s.loop.b } : null;
      songs.push({
        id: s.id,
        file: s.file,
        title: s.title,
        artist: strOrNull(s.artist),
        album: strOrNull(s.album),
        durationMs: isNum(s.durationMs) ? s.durationMs : null,
        sourceName: typeof s.sourceName === 'string' ? s.sourceName : s.file,
        bytes: isNum(s.bytes) ? s.bytes : 0,
        mime: strOrNull(s.mime),
        added: isNum(s.added) ? s.added : 0,
        bpm: isNum(s.bpm) ? s.bpm : null,
        beatFrame: isNum(s.beatFrame) ? s.beatFrame : null,
        loop,
        // campos novos só quando existem (músicas antigas continuam iguais ao salvar/ler)
        ...(s.tempoRange && isNum(s.tempoRange.min) && isNum(s.tempoRange.max) ? { tempoRange: { min: s.tempoRange.min, max: s.tempoRange.max } } : {}),
        ...(s.timbre && typeof s.timbre.name === 'string' && isCompleteDump(s.timbre.dump) ? { timbre: { name: s.timbre.name, dump: s.timbre.dump } } : {}),
      });
    }
    return { v: 1, songs };
  } catch {
    return EMPTY_LIBRARY;
  }
}

/** Tira extensão, id do YouTube do yt-dlp ("[dQw4w9WgXcQ]"), "(Official Video)" e afins. */
export function cleanTitle(name: string): string {
  let s = name.replace(/\.[a-z0-9]{2,5}$/i, '');
  s = s.replace(/_/g, ' ');
  s = s.replace(/\s*\[[A-Za-z0-9_-]{11}\]\s*$/, ''); // yt-dlp: "%(title)s [%(id)s].%(ext)s"
  s = s.replace(/\s*[([](official\s+(music\s+)?(video|audio|lyric\s+video)|official|audio|lyrics?|lyric video|video\s*clipe|clipe\s+oficial|hd|hq|4k|remastered(\s+\d{4})?)[)\]]/gi, '');
  return s.replace(/\s+/g, ' ').trim();
}

/** "Artista - Título" (hífen, meia-risca ou travessão com espaços) → partes. */
export function parseFileName(name: string): { title: string; artist: string | null } {
  const clean = cleanTitle(name);
  const m = clean.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (m) return { artist: m[1].trim(), title: m[2].trim() };
  return { title: clean || name, artist: null };
}

/** Monta a música a partir do que foi importado: metadados do arquivo primeiro, nome do arquivo depois. */
export function songFromImport(info: ImportInfo, now = Date.now(), id = newSongId(now)): Song {
  const fromName = parseFileName(info.sourceName);
  const title = info.title?.trim() || fromName.title || info.file;
  const artist = info.artist?.trim() || (info.title ? null : fromName.artist);
  return {
    id,
    file: info.file,
    title,
    artist: artist || null,
    album: info.album?.trim() || null,
    durationMs: isNum(info.durationMs) && info.durationMs > 0 ? Math.round(info.durationMs) : null,
    sourceName: info.sourceName,
    bytes: info.bytes,
    mime: info.mime,
    added: now,
    bpm: null,
    beatFrame: null,
    loop: null,
  };
}

/**
 * Música nova feita de um trecho [a, b) (quadros a 48 kHz) de `src`: herda artista, BPM (batida deslocada para o
 * novo início), timbre e faixa de andamento; o loop só fica se estiver dentro do trecho.
 */
export function trimmedSong(
  src: Song,
  info: { file: string; bytes: number; durationMs: number },
  a: number,
  b: number,
  now = Date.now(),
  id = newSongId(now),
): Song {
  const t = (f: number) => {
    const s = Math.round(f / 48000);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  let beatFrame: number | null = null;
  if (src.bpm && src.beatFrame != null) {
    const period = (60 / src.bpm) * 48000;
    beatFrame = Math.round((((src.beatFrame - a) % period) + period) % period);
  }
  const loop = src.loop && src.loop.a >= a && src.loop.b <= b ? { a: src.loop.a - a, b: src.loop.b - a } : null;
  return {
    id,
    file: info.file,
    title: `${src.title} (${t(a)}–${t(b)})`,
    artist: src.artist,
    album: src.album,
    durationMs: Math.round(info.durationMs),
    sourceName: `${src.sourceName} [${t(a)}–${t(b)}]`,
    bytes: info.bytes,
    mime: 'audio/wav',
    added: now,
    bpm: src.bpm,
    beatFrame,
    loop,
    ...(src.tempoRange ? { tempoRange: src.tempoRange } : {}),
    ...(src.timbre ? { timbre: src.timbre } : {}),
  };
}

/** Mesma música já importada (mesmo nome de origem e tamanho)? */
export function findDuplicate(lib: MusicLibrary, info: { sourceName: string; bytes: number }): Song | null {
  return lib.songs.find((s) => s.sourceName === info.sourceName && s.bytes === info.bytes && info.bytes > 0) ?? null;
}

export function addSong(lib: MusicLibrary, song: Song): MusicLibrary {
  return { ...lib, songs: [song, ...lib.songs.filter((s) => s.id !== song.id)] };
}

export function removeSong(lib: MusicLibrary, id: string): MusicLibrary {
  return { ...lib, songs: lib.songs.filter((s) => s.id !== id) };
}

export function updateSong(
  lib: MusicLibrary,
  id: string,
  patch: Partial<Pick<Song, 'title' | 'artist' | 'bpm' | 'beatFrame' | 'loop' | 'durationMs' | 'tempoRange' | 'timbre'>>,
): MusicLibrary {
  return {
    ...lib,
    songs: lib.songs.map((s) => {
      if (s.id !== id) return s;
      const next = { ...s, ...patch };
      if (patch.title != null) next.title = patch.title.trim() || s.title;
      return next;
    }),
  };
}

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Busca por título/artista (sem acento, sem maiúscula); mais recentes primeiro. */
export function searchSongs(lib: MusicLibrary, q: string): Song[] {
  const nq = norm(q.trim());
  return lib.songs
    .filter((s) => !nq || norm(s.title).includes(nq) || (s.artist != null && norm(s.artist).includes(nq)))
    .sort((a, b) => b.added - a.added);
}

/** O arquivo parece áudio que dá para importar? (MIME ou extensão; vídeo vale pelo áudio.) */
export function looksLikeAudio(name: string | null, mime: string | null): boolean {
  if (mime && (mime.startsWith('audio/') || mime.startsWith('video/') || mime === 'application/ogg')) return true;
  const ext = name?.split('.').pop()?.toLowerCase();
  return !!ext && AUDIO_EXTENSIONS.includes(ext);
}

/** 83 456 ms → "1:23"; com hora → "1:02:03". */
export function formatTime(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return '–:––';
  const t = Math.floor(ms / 1000);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** Tamanho em MB com uma casa ("4,2 MB"). */
export function formatBytes(b: number): string {
  if (b < 1e6) return `${Math.max(1, Math.round(b / 1e3))} kB`;
  return `${(b / 1e6).toFixed(1).replace('.', ',')} MB`;
}
