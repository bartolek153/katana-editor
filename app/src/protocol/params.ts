/**
 * Modelo de edição do BTS (ui.json = data/katana_ui.json, gerado por tools/gen_ui.py):
 * controle -> endereço, codificação e texto mostrado. Porte de tools/katana_gui.py.
 */
import uiJson from '../data/ui.json';
import { Addr, addOffset, parseAddr } from './sysex';

export type Enc = 'INTEGER1x7' | 'INTEGER2x7' | 'INTEGER4x4' | 'INTEGER2x4';

export type Control = {
  id: string;
  label: string;
  group: string; // ex. "AMP", "BOOSTER(1)", "FX_DETAIL(1)" (grupo-modelo)
  param: string;
  off: number; // deslocamento linear dentro do grupo
  bytes: number;
  enc: Enc;
  min: number;
  max: number;
  ofs: number; // valor guardado = valor mostrado + ofs
  kind: 'dial' | 'select' | 'switch';
  fmt?: string; // "stringer" do BTS (fórmula JS de exibição)
  values?: string[]; // nomes por valor (a partir de min)
  options?: [number, string][];
};

export type Section = {
  key: string;
  label: string;
  subst?: Record<string, number>;
  sw?: number; // índice em 20 00 08 xx
  color?: number; // índice em 20 00 04 xx
  type?: Control;
  pages?: Record<string, string>; // tipo -> página
  common?: Control[];
};

type UiData = {
  groups: Record<string, string>;
  sections: Section[];
  pages: Record<string, Control[]>;
  chain_orders: string[][];
  chain: Control[];
};

export const UI = uiJson as unknown as UiData;

const GROUP_BASE: Record<string, Addr> = Object.fromEntries(
  Object.entries(UI.groups).map(([g, a]) => [g, parseAddr(a)]),
);

export function section(key: string): Section {
  const s = UI.sections.find((x) => x.key === key);
  if (!s) throw new Error('seção desconhecida: ' + key);
  return s;
}

/** Grupo-modelo do BTS (ex. FX_DETAIL(1)) -> grupo real da seção na cor v (0 verde, 1 vermelho, 2 amarelo). */
export function instGroup(group: string, sec: Section | null, v: number): string {
  const m = /^(\w+)\((\d+)\)$/.exec(group);
  if (m && sec?.subst && m[1] in sec.subst) return `${m[1]}(${sec.subst[m[1]] + v})`;
  return group;
}

export function controlAddr(c: Control, sec: Section | null = null, v = 0): Addr {
  const g = instGroup(c.group, sec, v);
  const base = GROUP_BASE[g];
  if (!base) throw new Error('grupo sem endereço: ' + g);
  return addOffset(base, c.off);
}

/** valor mostrado -> bytes */
export function encode(c: Control, v: number): number[] {
  const raw = v + (c.ofs || 0);
  switch (c.enc) {
    case 'INTEGER4x4':
      return [(raw >> 12) & 0xf, (raw >> 8) & 0xf, (raw >> 4) & 0xf, raw & 0xf];
    case 'INTEGER2x7':
      return [(raw >> 7) & 0x7f, raw & 0x7f];
    case 'INTEGER2x4':
      return [(raw >> 4) & 0xf, raw & 0xf];
    default:
      return [raw & 0x7f];
  }
}

/** bytes -> valor mostrado */
export function decodeValue(c: Control, d: readonly number[]): number {
  let raw: number;
  switch (c.enc) {
    case 'INTEGER4x4':
      raw = (d[0] << 12) | (d[1] << 8) | (d[2] << 4) | d[3];
      break;
    case 'INTEGER2x7':
      raw = (d[0] << 7) | d[1];
      break;
    case 'INTEGER2x4':
      raw = (d[0] << 4) | d[1];
      break;
    default:
      raw = d[0];
  }
  return raw - (c.ofs || 0);
}

/** Traduz os poucos "stringers" JS do BTS para texto (sem eval). */
export function fmtStringer(js: string | undefined, v: number): string {
  const j = (js ?? '').replace(/\s/g, '');
  if (!j || j === 'value' || j.includes('toUpperCase')) return String(v);
  if (j.includes("'OFF'")) return v < 0 ? 'OFF' : String(v);
  if (j === 'value+1') return String(v + 1);
  let s: string;
  if (j.includes('value/2')) s = (v / 2).toFixed(1);
  else if (j.includes('value/10')) s = (v / 10).toFixed(1);
  else if (j.includes('value*2')) s = String(v * 2);
  else s = String(v);
  if (j.includes("'+'") && v > 0) s = '+' + s;
  const suf = /'([^']*)'\)?$/.exec(j);
  if (suf && suf[1] !== '+' && suf[1] !== '') {
    const u = suf[1].replace('<br>', '').trim();
    s += u === '%' ? '%' : ' ' + u;
  }
  return s;
}

export function showValue(c: Control, v: number): string {
  if (c.values && v - c.min >= 0 && v - c.min < c.values.length) return c.values[v - c.min];
  if (c.options) {
    const o = c.options.find(([val]) => val === v);
    if (o) return o[1];
  }
  return fmtStringer(c.fmt, v);
}

/** Controles da página do tipo t numa seção (ex. MOD com T.WAH). */
export function pageControls(sec: Section, t: number): Control[] {
  const page = sec.pages?.[String(t)];
  return [...(page ? UI.pages[page] ?? [] : []), ...(sec.common ?? [])];
}
