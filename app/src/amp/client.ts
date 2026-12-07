/**
 * Cliente do amp sobre um Transport: leituras (RQ1) em fila, escritas (DT1),
 * sequência de conexão do BTS e notificações espontâneas do painel.
 */
import { ADDR } from '../protocol/katana';
import { Addr, IDENTITY_REQUEST, decode, dt1, isIdentityReply, nibble, rq1, CMD_DT1 } from '../protocol/sysex';
import { Transport } from '../transport/types';

type Pending = {
  start: number;
  size: number;
  out: number[];
  resolve: (d: number[]) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

export type Notify = (addr: Addr, data: number[]) => void;

/** Rejeita se `p` não terminar em `ms` (uma escrita USB travada não pode parar a fila inteira). */
export function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(what + ' (tempo esgotado)')), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

export class AmpClient {
  private queue: Promise<unknown> = Promise.resolve();
  private pending: Pending | null = null;
  private identity: ((m: number[]) => void) | null = null;
  private listeners = new Set<Notify>();
  /** Esperando um DT1 do amp num endereço (resposta de comando, ex. PATCH_WRITE). */
  private waiters: { addr: number; resolve: (d: number[]) => void }[] = [];
  private off: () => void;
  /** Próximo envio permitido (ms): o amp é espaçado como o BTS faz, ver send(). */
  private nextAt = 0;
  /** Quando chegou a última mensagem do amp (resposta ou notificação). */
  lastRx = Date.now();
  /** Resposta ao identity request da conexão (modelo, revisão), para a tela Sobre. */
  identityReply: number[] | null = null;

  constructor(private t: Transport) {
    this.off = t.onMessage((m) => this.onMsg(m));
  }

  get kind() {
    return this.t.kind;
  }

  onNotify(cb: Notify) {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  private onMsg(m: number[]) {
    this.lastRx = Date.now();
    if (isIdentityReply(m)) {
      this.identity?.(m);
      return;
    }
    const d = decode(m);
    if (!d || d.cmd !== CMD_DT1) return;
    const a = nibble(d.addr);
    const w = this.waiters.findIndex((x) => x.addr === a);
    if (w >= 0) this.waiters.splice(w, 1)[0].resolve(d.data);
    const p = this.pending;
    if (p && a === p.start + p.out.length) {
      p.out.push(...d.data);
      if (p.out.length >= p.size) {
        clearTimeout(p.timer);
        this.pending = null;
        p.resolve(p.out.slice(0, p.size));
      }
      return;
    }
    this.listeners.forEach((cb) => cb(d.addr, d.data));
  }

  /**
   * O BTS espaça cada mensagem pelo tempo dela num cabo MIDI (3125 bytes/s) + 20 ms
   * (midi_controller.js, ProductSetting.interval). No USB fazemos o mesmo: rajadas mais rápidas
   * podem encher o buffer de entrada do amp. O amp simulado não precisa.
   */
  private async send(m: number[]) {
    if (this.t.kind === 'usb') {
      const wait = this.nextAt - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    }
    try {
      await this.t.send(m);
    } finally {
      this.nextAt = Date.now() + (m.length * 1000) / 3125 + 20;
    }
  }

  /** Conecta como o BTS: identity, liga o modo editor. Devolve a resposta do identity. */
  async connect(timeoutMs = 1500): Promise<number[]> {
    await this.t.open();
    const reply = await new Promise<number[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.identity = null;
        reject(new Error('o amp não respondeu ao identity request'));
      }, timeoutMs);
      this.identity = (m) => {
        clearTimeout(timer);
        this.identity = null;
        resolve(m);
      };
      this.send(IDENTITY_REQUEST).catch(reject);
    });
    this.identityReply = reply;
    await this.write(ADDR.editorMode, [0x01]);
    return reply;
  }

  /** Confere se o amp ainda responde (lê o número do patch atual; só leitura). */
  ping(): Promise<number> {
    return withTimeout(this.read(ADDR.currentPatch, 2, 800), 3000, 'amp não respondeu').then((d) => d[1] ?? 0);
  }

  async close() {
    this.off();
    await this.t.close();
  }

  /** RQ1 e espera os dados (blocos grandes chegam em várias mensagens com endereços seguidos). */
  read(addr: Addr, size: number, timeoutMs = 800): Promise<number[]> {
    const job = () =>
      new Promise<number[]>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pending = null;
          reject(new Error('sem resposta lendo ' + addr.map((x) => x.toString(16)).join(' ')));
        }, timeoutMs);
        this.pending = { start: nibble(addr), size, out: [], resolve, reject, timer };
        this.send(rq1(addr, size)).catch((e) => {
          clearTimeout(timer);
          this.pending = null;
          reject(e);
        });
      });
    const r = this.queue.then(job, job);
    this.queue = r.catch(() => undefined);
    return r;
  }

  /** DT1. Entra na mesma fila das leituras, para não cruzar com uma resposta pendente. */
  write(addr: Addr, data: readonly number[], timeoutMs = 1500): Promise<void> {
    const job = () => withTimeout(this.send(dt1(addr, data)), timeoutMs, 'escrita no amp');
    const r = this.queue.then(job, job);
    this.queue = r.catch(() => undefined);
    return r;
  }

  /**
   * DT1 de comando e espera o amp responder com um DT1 no mesmo endereço (como o util.waitForDT1Reply
   * do BTS, usado no PATCH_WRITE e no CMDID_EXPORT). Devolve os dados da resposta. A resposta também
   * vai para quem escuta as notificações.
   */
  writeAndWait(addr: Addr, data: readonly number[], timeoutMs: number): Promise<number[]> {
    const job = () =>
      new Promise<number[]>((resolve, reject) => {
        const waiter = {
          addr: nibble(addr),
          resolve: (d: number[]) => {
            clearTimeout(timer);
            resolve(d);
          },
        };
        const drop = () => {
          const i = this.waiters.indexOf(waiter);
          if (i >= 0) this.waiters.splice(i, 1);
        };
        const timer = setTimeout(() => {
          drop();
          reject(new Error('o amp não respondeu ao comando ' + addr.map((x) => x.toString(16).padStart(2, '0')).join(' ')));
        }, timeoutMs);
        this.waiters.push(waiter);
        withTimeout(this.send(dt1(addr, data)), 1500, 'escrita no amp').catch((e) => {
          clearTimeout(timer);
          drop();
          reject(e);
        });
      });
    const r = this.queue.then(job, job);
    this.queue = r.catch(() => undefined);
    return r;
  }
}
