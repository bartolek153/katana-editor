/**
 * Configurações globais do amp (região SYSTEM 10 00 ..), como o BTS mostra na janela SYSTEM.
 * Dados de system.json (tools/gen_system.py). Sem React Native, testável.
 *
 * Os valores ficam numa memória de bytes (endereço linear -> byte), igual ao amp: assim a mesma
 * memória serve para as três memórias do GLOBAL EQ e as duas do LINE OUT CUSTOM.
 */
import sysJson from '../data/system.json';
import { Control, decodeValue, encode } from '../protocol/params';
import { Addr, addOffset, hex, nibble, parseAddr } from '../protocol/sysex';
import type { Progress, Reader } from './patch';

/** seg = botões lado a lado; color = verde/vermelho/amarelo; knob/slider = contínuos; select = lista longa. */
export type Widget = 'seg' | 'color' | 'knob' | 'slider' | 'select';
export type SysControl = Control & { widget: Widget; init: number; when?: [string, number] };
export type SysSection = {
  key: string;
  label: string;
  bts: string; // nome da página no BTS
  hint: string;
  /** grupo-modelo -> parâmetro que escolhe a instância (instância = 1 + valor dele) */
  subst?: Record<string, string>;
  controls: SysControl[];
};
type SysData = {
  groups: Record<string, string>;
  blocks: { group: string; addr: string; size: number }[];
  sections: SysSection[];
  init: [string, number][];
  models: Record<string, string>;
  hidden: Record<string, string>;
};

export const SYS = sysJson as unknown as SysData;
export const SYS_SECTIONS = SYS.sections;

/** Memória dos bytes SYSTEM: endereço linear -> byte guardado. */
export type SysMem = ReadonlyMap<number, number>;

const SYSTEM_START = nibble([0x10, 0x00, 0x00, 0x00]);
const SYSTEM_END = nibble([0x11, 0x00, 0x00, 0x00]);

export function isSystemAddr(a: Addr): boolean {
  const n = nibble(a);
  return n >= SYSTEM_START && n < SYSTEM_END;
}

export function sysSection(key: string): SysSection {
  const s = SYS_SECTIONS.find((x) => x.key === key);
  if (!s) throw new Error('seção SYSTEM desconhecida: ' + key);
  return s;
}

function byParam(sec: SysSection, param: string): SysControl {
  const c = sec.controls.find((x) => x.param === param);
  if (!c) throw new Error(`parâmetro ${param} não está na seção ${sec.key}`);
  return c;
}

/** Grupo real do controle: ex. GLOBAL_PEQ(1) com a memória vermelha (1) escolhida -> GLOBAL_PEQ(2). */
export function sysGroup(c: SysControl, sec: SysSection, mem: SysMem): string {
  const m = /^(\w+)\((\d+)\)$/.exec(c.group);
  const sel = m && sec.subst?.[m[1]];
  if (!m || !sel) return c.group;
  return `${m[1]}(${1 + getValue(byParam(sec, sel), sec, mem)})`;
}

export function sysAddr(c: SysControl, sec: SysSection, mem: SysMem): Addr {
  const g = sysGroup(c, sec, mem);
  const base = SYS.groups[g];
  if (!base) throw new Error('grupo SYSTEM sem endereço: ' + g);
  return addOffset(parseAddr(base), c.off);
}

/** Valor mostrado do controle (o padrão do BTS se ainda não foi lido). */
export function valueAt(c: Control & { init: number }, addr: Addr, mem: SysMem): number {
  const a = nibble(addr);
  const d: number[] = [];
  for (let i = 0; i < c.bytes; i++) {
    const b = mem.get(a + i);
    if (b == null) return c.init;
    d.push(b);
  }
  return Math.max(c.min, Math.min(c.max, decodeValue(c, d)));
}

export function getValue(c: SysControl, sec: SysSection, mem: SysMem): number {
  return valueAt(c, sysAddr(c, sec, mem), mem);
}

/** Controle aparece? (ex. AIR FEEL só no modo AIR FEEL; bandas do GE-10 só com TYPE = GE-10) */
export function visible(c: SysControl, sec: SysSection, mem: SysMem): boolean {
  if (!c.when) return true;
  return getValue(byParam(sec, c.when[0]), sec, mem) === c.when[1];
}

/** Bytes a escrever para mostrar `v` (limitado ao mín/máx do mapa oficial). */
export function sysWrite(c: SysControl, sec: SysSection, mem: SysMem, v: number): { addr: Addr; data: number[] } {
  const value = Math.max(c.min, Math.min(c.max, Math.round(v)));
  return { addr: sysAddr(c, sec, mem), data: encode(c, value) };
}

/** Copia a memória com `data` gravado a partir de `addr`. */
export function withBytes(mem: SysMem, addr: Addr, data: readonly number[]): Map<number, number> {
  const out = new Map(mem);
  const a = nibble(addr);
  data.forEach((b, i) => out.set(a + i, b));
  return out;
}

export const SYS_BLOCKS = SYS.blocks.map((b) => ({ group: b.group, addr: parseAddr(b.addr), size: b.size }));

/** Lê todos os blocos usados pela tela (um RQ1 por grupo, como o BTS). Só leitura. */
export async function readSystem(amp: Reader, onProgress?: Progress): Promise<Map<number, number>> {
  let mem = new Map<number, number>();
  for (let i = 0; i < SYS_BLOCKS.length; i++) {
    const b = SYS_BLOCKS[i];
    mem = withBytes(mem, b.addr, await amp.read(b.addr, b.size, 1200));
    onProgress?.(i + 1, SYS_BLOCKS.length);
  }
  return mem;
}

/**
 * Resposta do identity: F0 7E dev 06 02 41 [fam fam] [mem mem] [rev rev rev rev] F7.
 * O BTS escolhe o modelo pelo 1º byte da revisão (byte 10; 05 = KATANA-50).
 */
export function describeIdentity(m: readonly number[] | null) {
  if (!m || m.length < 15) return null;
  const code = hex([m[10]]);
  return {
    model: SYS.models[code] ?? `desconhecido (${code})`,
    code,
    deviceId: hex([m[2]]),
    family: hex(m.slice(6, 8)),
    member: hex(m.slice(8, 10)),
    revision: hex(m.slice(10, 14)),
    raw: hex(m),
  };
}
