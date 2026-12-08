/**
 * Patch inteiro: os 86 blocos do patch temporário (20 00 00 00 .. 20 01 1E 00, 2649 bytes), como o BTS
 * lê. Um preset é essa leitura. Os patches gravados (20 10.., 20 20.. ...) têm o mesmo layout.
 */
import blocksJson from '../data/patch_blocks.json';
import { ADDR, NAME_LEN, patchNameAddr } from '../protocol/katana';
import { Addr, hex, nibble, u32 } from '../protocol/sysex';

export type Block = { addr: Addr; size: number };
export const PATCH_BLOCKS = (blocksJson as { addr: number[]; size: number }[]).map(
  (b) => ({ addr: b.addr as unknown as Addr, size: b.size }),
);
export const PATCH_BYTES = PATCH_BLOCKS.reduce((n, b) => n + b.size, 0);

/** Bytes de cada bloco, pela chave do endereço no patch temporário ("20 00 1C 00"). */
export type PatchDump = Record<string, number[]>;

export type Reader = { read(addr: Addr, size: number, timeoutMs?: number): Promise<number[]> };
export type Writer = { write(addr: Addr, data: readonly number[]): Promise<void> };
export type Progress = (done: number, total: number) => void;

const TEMP = nibble(ADDR.tempName); // 20 00 00 00

/** Endereço do bloco num patch gravado (n = 1..8) em vez do temporário. */
function inPatch(addr: Addr, patch: number | null): Addr {
  return patch == null ? addr : u32(nibble(addr) - TEMP + nibble(patchNameAddr(patch)));
}

/** Lê o patch temporário (patch = null) ou um patch gravado. Só leitura (RQ1). */
export async function readPatch(amp: Reader, patch: number | null = null, onProgress?: Progress): Promise<PatchDump> {
  const out: PatchDump = {};
  for (let i = 0; i < PATCH_BLOCKS.length; i++) {
    const b = PATCH_BLOCKS[i];
    out[hex(b.addr)] = await amp.read(inPatch(b.addr, patch), b.size, 1500);
    onProgress?.(i + 1, PATCH_BLOCKS.length);
  }
  return out;
}

/** Escreve um patch inteiro no patch TEMPORÁRIO (DT1 por bloco). Não grava em canal nenhum. */
export async function writeTemp(amp: Writer, dump: PatchDump, onProgress?: Progress): Promise<void> {
  for (let i = 0; i < PATCH_BLOCKS.length; i++) {
    const b = PATCH_BLOCKS[i];
    const data = dump[hex(b.addr)];
    if (data && data.length === b.size) await amp.write(b.addr, data);
    onProgress?.(i + 1, PATCH_BLOCKS.length);
  }
}

/** Lê de um dump como se fosse o amp (para reaproveitar loadPanel e mostrar o resumo do preset). */
export function dumpReader(dump: PatchDump): Reader {
  const blocks = PATCH_BLOCKS.map((b) => ({ start: nibble(b.addr), size: b.size, data: dump[hex(b.addr)] }));
  return {
    async read(addr, size) {
      if (hex(addr) === hex(ADDR.currentPatch)) return new Array(size).fill(0); // número do canal: não faz parte do patch
      const a = nibble(addr);
      const b = blocks.find((x) => a >= x.start && a + size <= x.start + x.size);
      if (!b?.data) throw new Error('endereço fora do preset: ' + hex(addr));
      return b.data.slice(a - b.start, a - b.start + size);
    },
  };
}

/** Troca o nome gravado dentro do dump (16 caracteres ASCII, completados com espaço). */
export function withName(dump: PatchDump, name: string): PatchDump {
  const ascii = name.replace(/[^\x20-\x7e]/g, '?').slice(0, NAME_LEN).padEnd(NAME_LEN, ' ');
  return { ...dump, [hex(ADDR.tempName)]: [...ascii].map((ch) => ch.charCodeAt(0)) };
}

export function isCompleteDump(d: unknown): d is PatchDump {
  if (!d || typeof d !== 'object') return false;
  return PATCH_BLOCKS.every((b) => {
    const v = (d as PatchDump)[hex(b.addr)];
    return Array.isArray(v) && v.length === b.size && v.every((x) => Number.isInteger(x) && x >= 0 && x < 128);
  });
}

/** Nome gravado dentro do dump (sem os espaços do fim). */
export function dumpName(dump: PatchDump): string {
  const b = dump[hex(ADDR.tempName)] ?? [];
  return String.fromCharCode(...b).replace(/\s+$/, '');
}
