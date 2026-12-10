/**
 * SysEx Roland do Katana Gen 3 (Model ID 01 05 07), porte do tools/katana.py.
 *   RQ1: F0 41 10 01 05 07 11 [a a a a] [s s s s] cs F7
 *   DT1: F0 41 10 01 05 07 12 [a a a a] [dados...] cs F7
 * Endereços e tamanhos são 4 bytes de 7 bits.
 */

export const MODEL = [0x01, 0x05, 0x07] as const;
export const DEV_ID = 0x10;
export const CMD_RQ1 = 0x11;
export const CMD_DT1 = 0x12;

export type Addr = readonly [number, number, number, number];

export const IDENTITY_REQUEST = [0xf0, 0x7e, 0x7f, 0x06, 0x01, 0xf7];

export function checksum(data: readonly number[]): number {
  const sum = data.reduce((a, b) => a + b, 0);
  return (128 - (sum % 128)) % 128;
}

/** inteiro -> 4 bytes de 7 bits */
export function u32(n: number): Addr {
  return [(n >>> 21) & 0x7f, (n >>> 14) & 0x7f, (n >>> 7) & 0x7f, n & 0x7f];
}

/** 4 bytes de 7 bits -> inteiro linear */
export function nibble(a: readonly number[]): number {
  return a[0] * 2097152 + a[1] * 16384 + a[2] * 128 + a[3];
}

export function parseAddr(s: string): Addr {
  const b = s.trim().split(/\s+/).map((x) => parseInt(x, 16));
  if (b.length !== 4 || b.some((x) => !(x >= 0 && x < 128))) throw new Error('endereço inválido: ' + s);
  return [b[0], b[1], b[2], b[3]];
}

export function addOffset(a: Addr, off: number): Addr {
  return u32(nibble(a) + off);
}

export function rq1(addr: Addr, size: number): number[] {
  const body = [...addr, ...u32(size)];
  return [0xf0, 0x41, DEV_ID, ...MODEL, CMD_RQ1, ...body, checksum(body), 0xf7];
}

export function dt1(addr: Addr, data: readonly number[]): number[] {
  const body = [...addr, ...data];
  return [0xf0, 0x41, DEV_ID, ...MODEL, CMD_DT1, ...body, checksum(body), 0xf7];
}

export type Decoded = { cmd: number; addr: Addr; data: number[]; checksumOk: boolean };

/** Mensagem Roland do Katana -> comando, endereço, dados. null se for outra coisa. */
export function decode(m: readonly number[]): Decoded | null {
  if (m.length < 12 || m[0] !== 0xf0 || m[1] !== 0x41 || m[m.length - 1] !== 0xf7) return null;
  if (m[3] !== MODEL[0] || m[4] !== MODEL[1] || m[5] !== MODEL[2]) return null;
  const body = m.slice(7, -2);
  return {
    cmd: m[6],
    addr: [body[0], body[1], body[2], body[3]],
    data: body.slice(4),
    checksumOk: checksum(body) === m[m.length - 2],
  };
}

/** Resposta ao Identity Request: F0 7E 10 06 02 41 ... F7 */
export function isIdentityReply(m: readonly number[]): boolean {
  return m.length >= 6 && m[0] === 0xf0 && m[1] === 0x7e && m[3] === 0x06 && m[4] === 0x02 && m[5] === 0x41;
}

export function hex(b: readonly number[]): string {
  return b.map((x) => x.toString(16).toUpperCase().padStart(2, '0')).join(' ');
}

export function ascii(b: readonly number[]): string {
  return b.map((c) => (c >= 32 && c < 127 ? String.fromCharCode(c) : ' ')).join('');
}
