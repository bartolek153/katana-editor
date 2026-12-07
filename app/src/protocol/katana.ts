/** Endereços confirmados do Katana Gen 3 (ver CLAUDE.md, "Mapa de endereços"). */
import { Addr, addOffset, nibble, u32 } from './sysex';

export const ADDR = {
  currentPatch: [0x00, 0x00, 0x00, 0x00] as Addr, // 2 bytes: 00 nn
  editorMode: [0x7f, 0x00, 0x00, 0x01] as Addr, // DT1 01 = liga (amp passa a notificar o painel)
  patchSelect: [0x7f, 0x00, 0x01, 0x00] as Addr, // DT1 00 nn = troca de patch
  tempName: [0x20, 0x00, 0x00, 0x00] as Addr, // 16 ASCII do patch temporário
  chain: [0x20, 0x00, 0x02, 0x00] as Addr, // 0..8
  colors: [0x20, 0x00, 0x04, 0x00] as Addr, // 5 bytes: BOOSTER MOD FX DELAY REVERB (0 verde 1 vermelho 2 amarelo)
  amp: [0x20, 0x00, 0x06, 0x00] as Addr, // 10 bytes
  switches: [0x20, 0x00, 0x08, 0x00] as Addr, // 6 bytes: BOOSTER MOD FX DELAY DELAY2 REVERB
} as const;

export const NAME_LEN = 16;

/** Nome do patch gravado n (0 = PANEL, 1..4 = A CH1..4, 5..8 = B CH1..4). */
export function patchNameAddr(n: number): Addr {
  return u32(nibble([0x20, 0x10, 0x00, 0x00]) + n * nibble([0x00, 0x10, 0x00, 0x00]));
}

/** Katana-50 Gen 3: só 4 canais. CH3/CH4 (patches 3, 4, 7, 8) ficam ocultos. */
export const CHANNELS = [
  { patch: 0, label: 'PANEL' },
  { patch: 1, label: 'A: CH1' },
  { patch: 2, label: 'A: CH2' },
  { patch: 5, label: 'B: CH1' },
  { patch: 6, label: 'B: CH2' },
] as const;

export const AMP_TYPES = ['ACOUSTIC', 'CLEAN', 'PUSHED', 'CRUNCH', 'LEAD', 'BROWN'];
/** offsets dentro de ADDR.amp */
export const AMP = { gain: 0, volume: 1, bass: 2, middle: 3, treble: 4, presence: 5, power: 6, type: 7, resonance: 8, variation: 9 };
export const AMP_KNOBS: [keyof typeof AMP, string][] = [
  ['gain', 'GAIN'], ['volume', 'VOLUME'], ['bass', 'BASS'], ['middle', 'MIDDLE'], ['treble', 'TREBLE'], ['presence', 'PRESENCE'],
];

export const COLORS = [
  { name: 'verde', letter: 'V', hex: '#2E9D3A', fg: '#FFFFFF' },
  { name: 'vermelho', letter: 'R', hex: '#D9483B', fg: '#FFFFFF' },
  { name: 'amarelo', letter: 'A', hex: '#E8B500', fg: '#1A1A1A' },
] as const;

export function swAddr(i: number): Addr {
  return addOffset(ADDR.switches, i);
}
export function colorAddr(i: number): Addr {
  return addOffset(ADDR.colors, i);
}
export function ampAddr(off: number): Addr {
  return addOffset(ADDR.amp, off);
}

export function nameFromBytes(b: readonly number[]): string {
  return b.map((c) => (c >= 32 && c < 127 ? String.fromCharCode(c) : ' ')).join('').trimEnd();
}
