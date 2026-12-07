/**
 * Lógica pura do medidor/gravação (sem React nem módulo nativo; testada em meter.test.ts).
 * Os níveis chegam do nativo em dBFS (−150 = silêncio) a cada ~50 ms.
 */
import type { AudioLevel, EndReason } from '../../modules/katana-usb';

export const SILENCE_DB = -150;

/** Posição na barra do medidor (0..1) para um nível em dBFS; abaixo de `floor` = 0, 0 dBFS = 1. */
export function meterFraction(db: number, floor = -60): number {
  if (!Number.isFinite(db) || db <= floor) return 0;
  return Math.min(1, (db - floor) / -floor);
}

/** "−12.3", "−∞" para silêncio, "+0.4" acima de 0 dBFS. */
export function formatDb(db: number): string {
  if (!Number.isFinite(db) || db <= SILENCE_DB + 1) return '−∞';
  const s = Math.abs(db).toFixed(1);
  return db < 0 && s !== '0.0' ? `−${s}` : db > 0 && s !== '0.0' ? `+${s}` : s;
}

/** Tempo de gravação: "0:07.3", "12:34.5", "1:02:03". */
export function formatClock(seconds: number): string {
  const t = Math.max(0, seconds);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = Math.floor(t % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  const d = Math.floor((t * 10) % 10);
  return `${m}:${String(s).padStart(2, '0')}.${d}`;
}

/** "980 KB", "23,4 MB", "1,25 GB" (vírgula decimal). */
export function formatBytes(n: number): string {
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = n;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  const s = i === 0 || v >= 100 ? Math.round(v).toString() : v >= 10 ? v.toFixed(1) : v.toFixed(2);
  return `${s.replace('.', ',')} ${units[i]}`;
}

/** Bytes por segundo de cada formato (float32, 48 kHz): para estimar espaço. */
export function bytesPerSecond(layout: 'stereo' | 'stereo+dry' | 'quad'): number {
  const ch = layout === 'stereo' ? 2 : layout === 'stereo+dry' ? 3 : 4;
  return 48000 * 4 * ch;
}

/** Pico segurado por um tempo e depois caindo devagar (estilo medidor de console). */
export type Hold = { db: number; at: number };

export function holdPeaks(prev: Hold[] | null, peaks: number[], now: number, holdMs = 1500, fallDbPerS = 20): Hold[] {
  return peaks.map((p, i) => {
    const h = prev?.[i];
    if (!h || p >= h.db) return { db: p, at: now };
    const age = now - h.at;
    if (age <= holdMs) return h;
    const fallen = h.db - ((age - holdMs) / 1000) * fallDbPerS;
    return fallen > p ? { db: fallen, at: h.at } : { db: p, at: now };
  });
}

const REASONS: Record<EndReason, string> = {
  user: 'parada pelo usuário',
  device: 'o amp foi desconectado — o arquivo foi salvo até ali',
  io: 'erro de escrita (armazenamento cheio?) — o arquivo foi salvo até ali',
  limit: 'chegou ao limite de 4 GB do WAV',
  capture: 'a captura foi desligada durante a gravação',
  none: '',
};

export function reasonText(r: EndReason): string {
  return REASONS[r] ?? r;
}

/** Avisos sobre a qualidade da captura (vazio = tudo certo). */
export function captureWarnings(l: AudioLevel): string[] {
  const w: string[] = [];
  if (l.lostFrames > 0) w.push(`${l.lostFrames} quadros perdidos (escrita atrasada)`);
  if (l.pktErrors > 0) w.push(`${l.pktErrors} pacotes USB com erro`);
  if (l.xferErrors > 0) w.push(`${l.xferErrors} transferências com erro`);
  if (l.misaligned > 0) w.push(`${l.misaligned} pacotes desalinhados`);
  if (l.absurd > 0) w.push(`${l.absurd} amostras inválidas (NaN)`);
  if (l.rate !== undefined && l.captureSeconds > 3 && Math.abs(l.rate - 48000) > 240) {
    w.push(`taxa ${Math.round(l.rate)} Hz (esperado 48000)`);
  }
  const clipped = l.clips.slice(0, 2).reduce((a, b) => a + b, 0);
  if (clipped > 0) w.push(`${clipped} amostras em 0 dBFS no som processado (clip)`);
  return w;
}
