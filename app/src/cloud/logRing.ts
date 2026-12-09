/**
 * Anel em memória com as últimas linhas do console (log/info/warn/error), para anexar ao reporte de bug.
 * `installLogRing()` é chamado no começo do app (index.ts) e embrulha o console sem mudar o que ele faz.
 * Nada vai para disco nem para a rede sozinho: só quando o usuário envia um reporte com "anexar log".
 */
export const LOG_LINES = 500;
const MAX_LINE = 4000;

type Level = 'log' | 'info' | 'warn' | 'error';
const TAG: Record<Level, string> = { log: 'I', info: 'I', warn: 'W', error: 'E' };

export class LogRing {
  private buf: string[] = [];
  private next = 0;
  private full = false;
  constructor(readonly size = LOG_LINES) {}

  push(line: string) {
    const l = line.length > MAX_LINE ? line.slice(0, MAX_LINE) + '…' : line;
    if (this.buf.length < this.size) this.buf.push(l);
    else {
      this.buf[this.next] = l;
      this.full = true;
    }
    this.next = (this.next + 1) % this.size;
  }

  lines(): string[] {
    return this.full ? [...this.buf.slice(this.next), ...this.buf.slice(0, this.next)] : this.buf.slice();
  }

  /** Últimas linhas que cabem em `maxBytes` (UTF-8), mais antigas primeiro. */
  text(maxBytes = Infinity): string {
    const ls = this.lines();
    const out: string[] = [];
    let bytes = 0;
    for (let i = ls.length - 1; i >= 0; i--) {
      const b = utf8Length(ls[i]) + 1;
      if (bytes + b > maxBytes) break;
      bytes += b;
      out.push(ls[i]);
    }
    return out.reverse().join('\n');
  }

  clear() {
    this.buf = [];
    this.next = 0;
    this.full = false;
  }
}

export function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

function fmtArg(a: unknown): string {
  if (typeof a === 'string') return a;
  if (a instanceof Error) return a.stack ? `${a.message}\n${a.stack}` : `${a.name}: ${a.message}`;
  if (a === undefined) return 'undefined';
  try {
    const s = JSON.stringify(a);
    return s === undefined ? String(a) : s;
  } catch {
    return String(a);
  }
}

function hhmmss(d: Date): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

export function formatLine(level: Level, args: unknown[], at = new Date()): string {
  return `${hhmmss(at)} ${TAG[level]} ${args.map(fmtArg).join(' ')}`;
}

export const logRing = new LogRing();
let installed = false;

/** Embrulha console.log/info/warn/error (uma vez). O console original continua sendo chamado. */
export function installLogRing(ring: LogRing = logRing, con: Pick<Console, Level> = console): void {
  if (ring === logRing && installed) return;
  if (ring === logRing) installed = true;
  for (const level of ['log', 'info', 'warn', 'error'] as Level[]) {
    const orig = con[level].bind(con);
    con[level] = (...args: unknown[]) => {
      try {
        ring.push(formatLine(level, args));
      } catch {
        // o log nunca pode derrubar o app
      }
      orig(...args);
    };
  }
}
