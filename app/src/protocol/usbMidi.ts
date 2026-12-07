/**
 * Empacotamento USB-MIDI (eventos de 4 bytes, cabo 0), como o Katana usa nos endpoints
 * bulk 0x03 (OUT) e 0x84 (IN). Confirmado por usbmon:
 *   identity request = 04 F0 7E 7F | 07 06 01 F7
 * CIN 4 = SysEx começa/continua (3 bytes), 5/6/7 = SysEx termina com 1/2/3 bytes.
 */

export function packSysEx(msg: readonly number[], cable = 0): number[] {
  const out: number[] = [];
  const c = (cable & 0x0f) << 4;
  let i = 0;
  while (msg.length - i > 3) {
    out.push(c | 0x4, msg[i], msg[i + 1], msg[i + 2]);
    i += 3;
  }
  const rest = msg.length - i;
  if (rest === 3) out.push(c | 0x7, msg[i], msg[i + 1], msg[i + 2]);
  else if (rest === 2) out.push(c | 0x6, msg[i], msg[i + 1], 0);
  else if (rest === 1) out.push(c | 0x5, msg[i], 0, 0);
  return out;
}

/** Bytes de dados MIDI de cada CIN (eventos de canal entram só para não quebrar o fluxo). */
const CIN_LEN: Record<number, number> = {
  0x2: 2, 0x3: 3, 0x4: 3, 0x5: 1, 0x6: 2, 0x7: 3,
  0x8: 3, 0x9: 3, 0xa: 3, 0xb: 3, 0xc: 2, 0xd: 2, 0xe: 3, 0xf: 1,
};

/**
 * Junta pacotes USB-MIDI recebidos em mensagens SysEx completas.
 * Guarda estado entre chamadas (uma mensagem longa vem em várias transferências).
 */
export class UsbMidiParser {
  private cur: number[] | null = null;

  feed(packet: readonly number[]): number[][] {
    const done: number[][] = [];
    for (let i = 0; i + 4 <= packet.length; i += 4) {
      const cin = packet[i] & 0x0f;
      const n = CIN_LEN[cin] ?? 0;
      for (let j = 1; j <= n; j++) {
        const b = packet[i + j];
        if (b === 0xf0) this.cur = [0xf0];
        else if (this.cur) {
          this.cur.push(b);
          if (b === 0xf7) {
            done.push(this.cur);
            this.cur = null;
          }
        }
      }
    }
    return done;
  }
}
