/**
 * Publicação no Instagram (sem React Native; testável): data/hora local do aparelho → ISO 8601 com fuso,
 * limites do agendamento do backend (de 1 min a 75 dias à frente) e rótulos dos estados.
 */
import type { Post, PostStatus } from './types';

export const MIN_AHEAD_MS = 60_000;
export const MAX_AHEAD_MS = 75 * 24 * 3600_000;

/** Date → "2026-12-09T20:30:00-03:00" (hora local do aparelho com o fuso dele). */
export function toLocalIso(d: Date): string {
  const p = (n: number) => String(Math.trunc(Math.abs(n))).padStart(2, '0');
  const off = -d.getTimezoneOffset(); // minutos a leste de UTC
  const sign = off >= 0 ? '+' : '-';
  return (
    `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}` +
    `${sign}${p(off / 60)}:${p(off % 60)}`
  );
}

/** Dia (0 = hoje) + hora/minuto locais → Date. */
export function scheduleDate(now: Date, dayOffset: number, hour: number, minute: number): Date {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset, hour, minute, 0, 0);
  return d;
}

export function scheduleProblem(when: Date, now: Date): string | null {
  const dt = when.getTime() - now.getTime();
  if (dt < MIN_AHEAD_MS) return 'Escolha um horário pelo menos 1 minuto à frente.';
  if (dt > MAX_AHEAD_MS) return 'O Instagram só agenda até 75 dias à frente.';
  return null;
}

/** Próximo horário "redondo" (múltiplo de 15 min) daqui a pelo menos 1 h: sugestão inicial do agendamento. */
export function suggestedSlot(now: Date): { dayOffset: number; hour: number; minute: number } {
  const t = new Date(now.getTime() + 3600_000);
  const m = Math.ceil(t.getMinutes() / 15) * 15;
  t.setMinutes(m, 0, 0);
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const day = new Date(t.getFullYear(), t.getMonth(), t.getDate());
  return { dayOffset: Math.round((day.getTime() - start.getTime()) / 86400_000), hour: t.getHours(), minute: t.getMinutes() };
}

export const STATUS_LABEL: Record<PostStatus, string> = {
  scheduled: 'Agendado',
  queued: 'Na fila',
  processing: 'Publicando…',
  published: 'Publicado',
  failed: 'Falhou',
  canceled: 'Cancelado',
};

export function postWhen(p: Post): string {
  const d = p.publishAt ? new Date(p.publishAt) : new Date(p.createdAt);
  if (isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
