/** Controles da aba "EQ e mais", resolvidos a partir do modelo do BTS (sem React Native, testável). */
import { Control, UI, controlAddr, section } from '../protocol/params';
import { Addr, nibble } from '../protocol/sysex';

export type Key = 'eq1' | 'eq2' | 'ns' | 'solo' | 'contour' | 'sendreturn';
export type Ctl = { c: Control; addr: Addr; key: number };

export const BLOCKS: { key: Key; label: string }[] = [
  { key: 'eq1', label: 'EQ 1' },
  { key: 'eq2', label: 'EQ 2' },
  { key: 'ns', label: 'NS' },
  { key: 'solo', label: 'SOLO' },
  { key: 'contour', label: 'CONTOUR' },
  { key: 'sendreturn', label: 'SEND/RETURN' },
];

function ctl(c: Control, sec: Key): Ctl {
  const addr = controlAddr(c, section(sec));
  return { c, addr, key: nibble(addr) };
}

/** Controle da seção pelo grupo e rótulo (o SOLO repete rótulos como SW, LEVEL e HIGH CUT). */
function find(sec: Key, group: string, label: string): Ctl {
  const c = section(sec).common!.find((x) => x.group === group && x.label === label);
  if (!c) throw new Error(`controle ${sec}/${group}/${label} não existe no ui.json`);
  return ctl(c, sec);
}

export const dials = (cs: Ctl[]) => cs.filter((x) => x.c.kind === 'dial');

/** Tudo que a aba usa, resolvido uma vez (endereços fixos: estas seções não têm cor). */
export function buildModel() {
  const eq = (k: 'eq1' | 'eq2') => {
    const sec = section(k);
    const pages = Object.fromEntries(
      Object.entries(sec.pages!).map(([t, page]) => [Number(t), (UI.pages[page] ?? []).map((c) => ctl(c, k))]),
    );
    return { sw: find(k, sec.type!.group, 'SW'), pos: find(k, sec.type!.group, 'POSITION'), type: ctl(sec.type!, k), pages };
  };
  const solo = {
    sw: find('solo', 'SOLO_COM', 'SW'),
    level: find('solo', 'SOLO_COM', 'LEVEL'),
    eq: dials(section('solo').common!.filter((c) => c.group === 'SOLO_EQ').map((c) => ctl(c, 'solo'))),
    dlySw: find('solo', 'SOLO_DELAY', 'SW'),
    dly: dials(section('solo').common!.filter((c) => c.group === 'SOLO_DELAY').map((c) => ctl(c, 'solo'))),
  };
  const contour = {
    active: find('contour', 'CONTOUR_COM', 'CONTOUR'),
    slots: [1, 2, 3].map((n) => dials(section('contour').common!.filter((c) => c.group === `CONTOUR(${n})`).map((c) => ctl(c, 'contour')))),
  };
  const ns = { sw: find('ns', 'NS', 'SW'), knobs: [find('ns', 'NS', 'THRESHOLD'), find('ns', 'NS', 'RELEASE')] };
  const sr = {
    sw: find('sendreturn', 'SENDRETURN', 'SW'),
    pos: find('sendreturn', 'SENDRETURN', 'POSITION'),
    mode: find('sendreturn', 'SENDRETURN', 'MODE'),
    knobs: [find('sendreturn', 'SENDRETURN', 'SEND LEVEL'), find('sendreturn', 'SENDRETURN', 'RETURN LEVEL')],
  };
  const eq1 = eq('eq1');
  const eq2 = eq('eq2');
  const all: Ctl[] = [
    eq1.sw, eq1.pos, eq1.type, ...Object.values(eq1.pages).flat(),
    eq2.sw, eq2.pos, eq2.type, ...Object.values(eq2.pages).flat(),
    ns.sw, ...ns.knobs, solo.sw, solo.level, ...solo.eq, solo.dlySw, ...solo.dly,
    contour.active, ...contour.slots.flat(), sr.sw, sr.pos, sr.mode, ...sr.knobs,
  ];
  return { eq1, eq2, ns, solo, contour, sr, all };
}

