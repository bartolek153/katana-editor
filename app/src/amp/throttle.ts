/**
 * Escritas de controles contínuos (knob, slider): no máximo uma a cada `ms` por endereço, e a última
 * mudança sempre chega ao amp. Mesma regra do useKatana (state.ts), separada para outras telas.
 */
import { Addr, nibble } from '../protocol/sysex';

type Send = (addr: Addr, data: number[]) => void;

export function createThrottle(send: Send, ms = 40) {
  const last = new Map<number, number>();
  const pending = new Map<number, { t: ReturnType<typeof setTimeout>; addr: Addr; data: number[] }>();
  const fire = (key: number) => {
    const p = pending.get(key);
    if (!p) return;
    clearTimeout(p.t);
    pending.delete(key);
    last.set(key, Date.now());
    send(p.addr, p.data);
  };
  return {
    write(addr: Addr, data: number[]) {
      const key = nibble(addr);
      const old = pending.get(key);
      if (old) clearTimeout(old.t);
      const wait = Math.max(0, ms - (Date.now() - (last.get(key) ?? 0)));
      pending.set(key, { t: setTimeout(() => fire(key), wait), addr, data });
    },
    /** Manda já o que está esperando (ao fechar a tela, nada se perde). */
    flush() {
      [...pending.keys()].forEach(fire);
    },
  };
}
