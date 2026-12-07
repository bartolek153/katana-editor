/** Leitura do painel (patch atual) a partir do amp ou de um preset. Sem React, para os testes. */
import { AmpClient } from './client';
import { FX_KEYS, FxKey } from './effects';
import { Reader } from './patch';
import { ADDR, NAME_LEN, nameFromBytes } from '../protocol/katana';
import { Control, controlAddr, decodeValue, section } from '../protocol/params';
import { Addr, nibble, u32 } from '../protocol/sysex';

export type FxState = { on: boolean; color: number; types: number[] };
export type PanelState = {
  patch: number;
  name: string;
  chain: number;
  amp: number[];
  fx: Record<FxKey, FxState>;
  pedalfx: { on: boolean; type: number };
};

export const PEDALFX = () => {
  const sec = section('pedalfx');
  return { sw: sec.common!.find((c) => c.label === 'SW')!, type: sec.type! };
};

export async function loadPanel(amp: Reader): Promise<PanelState> {
  const cur = await amp.read(ADDR.currentPatch, 2);
  const name = nameFromBytes(await amp.read(ADDR.tempName, NAME_LEN));
  const [chain] = await amp.read(ADDR.chain, 1);
  const colors = await amp.read(ADDR.colors, 5);
  const sw = await amp.read(ADDR.switches, 6);
  const ampVals = await amp.read(ADDR.amp, 10);
  const fx = {} as Record<FxKey, FxState>;
  for (const key of FX_KEYS) {
    const sec = section(key);
    const types: number[] = [];
    for (let v = 0; v < 3; v++) {
      const c = sec.type!;
      types.push(decodeValue(c, await amp.read(controlAddr(c, sec, v), c.bytes)));
    }
    fx[key] = { on: sw[sec.sw!] === 1, color: colors[sec.color!] ?? 0, types };
  }
  const pf = PEDALFX();
  const pfSec = section('pedalfx');
  const pedalfx = {
    on: decodeValue(pf.sw, await amp.read(controlAddr(pf.sw, pfSec), 1)) === 1,
    type: decodeValue(pf.type, await amp.read(controlAddr(pf.type, pfSec), 1)),
  };
  return { patch: cur[1] ?? 0, name, chain: chain ?? 0, amp: ampVals, fx, pedalfx };
}

/** Lê vários controles agrupando por grupo (uma leitura por bloco contíguo). */
export async function readControls(amp: AmpClient, ctls: { c: Control; addr: Addr }[]): Promise<number[]> {
  const spans = new Map<number, [number, number]>();
  for (const { c, addr } of ctls) {
    const a = nibble(addr);
    const g = a - c.off; // base do grupo
    const s = spans.get(g);
    spans.set(g, s ? [Math.min(s[0], a), Math.max(s[1], a + c.bytes)] : [a, a + c.bytes]);
  }
  const data = new Map<number, [number, number[]]>();
  for (const [g, [a0, a1]] of spans) data.set(g, [a0, await amp.read(u32(a0), a1 - a0, 1200)]);
  return ctls.map(({ c, addr }) => {
    const [a0, d] = data.get(nibble(addr) - c.off)!;
    const i = nibble(addr) - a0;
    return decodeValue(c, d.slice(i, i + c.bytes));
  });
}

