/**
 * Amp simulado: responde RQ1/DT1 como o Katana (memória por endereço), troca de patch,
 * identity request. Serve para desenvolver as telas no Expo Go, sem o amp.
 * Patches gravados ficam em 20 10.. + n × 00 10 00 00 (mesmo layout do temporário 20 00..):
 * PATCH_SELECT copia o gravado para o temporário (então reselecionar descarta as edições) e
 * PATCH_WRITE copia o temporário para o gravado, respondendo como o amp (DT1 no endereço do comando).
 */
import { ADDR, AMP, AMP_TYPES, patchNameAddr } from '../protocol/katana';
import { Control, UI, controlAddr, encode, section } from '../protocol/params';
import { Addr, CMD_DT1, CMD_RQ1, IDENTITY_REQUEST, decode, dt1, nibble, parseAddr, u32 } from '../protocol/sysex';
import { SYS } from '../amp/systemModel';
import { Transport } from './types';

const TEMP_START = nibble([0x20, 0x00, 0x00, 0x00]);
const TEMP_END = nibble([0x20, 0x10, 0x00, 0x00]);
const NUM_PATCHES = 9; // PANEL + A CH1..4 + B CH1..4
const PATCH_NAMES = ['KATANA', 'KATANA', 'Base', 'KATANA', 'KATANA', 'KATANA', 'KATANA', 'KATANA', 'KATANA'];

type Mem = Map<number, number>;

function put(mem: Mem, a: Addr, data: readonly number[]) {
  const base = nibble(a);
  data.forEach((b, i) => mem.set(base + i, b));
}

function putCtl(mem: Mem, c: Control, secKey: string | null, v: number, value: number) {
  put(mem, controlAddr(c, secKey ? section(secKey) : null, v), encode(c, value));
}

function nameBytes(s: string): number[] {
  return Array.from(s.padEnd(16, ' ').slice(0, 16), (ch) => ch.charCodeAt(0) & 0x7f);
}

/** Patch temporário inicial: todo controle em 0 (ou no mínimo), mais um timbre de exemplo. */
function seedTemp(patch: number): Mem {
  const mem: Mem = new Map();
  for (const sec of UI.sections) {
    const ctls: Control[] = [...(sec.type ? [sec.type] : []), ...(sec.common ?? [])];
    for (const p of Object.values(sec.pages ?? {})) ctls.push(...(UI.pages[p] ?? []));
    const nv = sec.subst ? 3 : 1;
    for (let v = 0; v < nv; v++) {
      for (const c of ctls) putCtl(mem, c, sec.key, v, Math.max(c.min, Math.min(c.max, 0)));
    }
  }
  put(mem, ADDR.tempName, nameBytes(PATCH_NAMES[patch] ?? 'KATANA'));
  put(mem, ADDR.chain, [3]);
  const amp = new Array(10).fill(0);
  amp[AMP.gain] = 40 + ((patch * 11) % 50);
  amp[AMP.volume] = 84;
  amp[AMP.bass] = 69;
  amp[AMP.middle] = 56;
  amp[AMP.treble] = 54;
  amp[AMP.presence] = 50;
  amp[AMP.type] = (patch + 2) % AMP_TYPES.length;
  put(mem, ADDR.amp, amp);
  put(mem, ADDR.colors, [1, 2, 1, 0, 0]);
  put(mem, ADDR.switches, [1, 0, 0, patch % 2, 0, 1]);
  const types: Record<string, number[]> = {
    booster: [9, 11, 13], // BLUES DRIVE, T-SCREAM, DISTORTION
    mod: [23, 25, 12], // CHORUS, PHASER 90E, HARMONIST
    fx: [16, 0, 29], // TREMOLO, T.WAH, HEAVY OCTAVE
    delay: [0, 3, 4], // DIGITAL, ANALOG, TAPE ECHO
    reverb: [0, 3, 2], // PLATE, SPRING, HALL
  };
  for (const [k, ts] of Object.entries(types)) {
    const sec = section(k);
    ts.forEach((t, v) => putCtl(mem, sec.type!, k, v, t));
  }
  return mem;
}

export class MockTransport implements Transport {
  readonly kind = 'mock' as const;
  private listeners = new Set<(m: number[]) => void>();
  private mem: Mem = new Map();
  private patch = 1;
  private latencyMs: number;
  /** Estado do CMDID_PREVIEW_MUTE (o PATCH_WRITE do BTS muta e o EXPORT desmuta). */
  muted = false;
  /** Para testes: o amp não responde aos comandos de gravação (PATCH_WRITE / EXPORT). */
  silentCommands = false;
  /** Para testes: comandos recebidos (endereço em hex e dados), na ordem. */
  readonly log: { addr: number; data: number[] }[] = [];

  constructor(latencyMs = 8) {
    this.latencyMs = latencyMs;
    for (let n = 0; n < NUM_PATCHES; n++) {
      const base = nibble(patchNameAddr(n));
      for (const [k, v] of seedTemp(n)) this.mem.set(k - TEMP_START + base, v);
    }
    // região SYSTEM (10 00 ..) com os valores iniciais do mapa do BTS (configurações de fábrica)
    for (const [a, raw] of SYS.init) put(this.mem, parseAddr(a), [raw]);
    this.loadPatch(this.patch);
  }

  async open() {}
  async close() {
    this.listeners.clear();
  }

  onMessage(cb: (m: number[]) => void) {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  private emit(m: number[]) {
    setTimeout(() => this.listeners.forEach((cb) => cb(m)), this.latencyMs);
  }

  /** Copia o patch gravado n para o temporário. */
  private loadPatch(n: number) {
    this.patch = n;
    for (const k of [...this.mem.keys()]) if (k >= TEMP_START && k < TEMP_END) this.mem.delete(k);
    const base = nibble(patchNameAddr(n));
    for (const [k, v] of [...this.mem]) if (k >= base && k < base + (TEMP_END - TEMP_START)) this.mem.set(k - base + TEMP_START, v);
    put(this.mem, ADDR.currentPatch, [0, n]);
  }

  /** Copia o temporário para o patch gravado n (o que o PATCH_WRITE faz no amp). */
  private storePatch(n: number) {
    const base = nibble(patchNameAddr(n));
    for (const k of [...this.mem.keys()]) if (k >= base && k < base + (TEMP_END - TEMP_START)) this.mem.delete(k);
    for (const [k, v] of [...this.mem]) if (k >= TEMP_START && k < TEMP_END) this.mem.set(k - TEMP_START + base, v);
  }

  async send(m: number[]) {
    if (m.length === IDENTITY_REQUEST.length && m.every((b, i) => b === IDENTITY_REQUEST[i])) {
      this.emit([0xf0, 0x7e, 0x10, 0x06, 0x02, 0x41, 0x07, 0x05, 0x00, 0x00, 0x05, 0x00, 0x00, 0x00, 0xf7]);
      return;
    }
    const d = decode(m);
    if (!d) return;
    const a = nibble(d.addr);
    if (d.cmd === CMD_RQ1) {
      const size = nibble(d.data.slice(0, 4));
      const out: number[] = [];
      for (let i = 0; i < size; i++) out.push(this.mem.get(a + i) ?? 0);
      // blocos grandes vêm em pedaços de até 128 bytes com endereços seguidos
      for (let i = 0; i < out.length; i += 128) this.emit(dt1(u32(a + i), out.slice(i, i + 128)));
    } else if (d.cmd === CMD_DT1) {
      if (a >= nibble([0x7f, 0, 0, 0])) this.log.push({ addr: a, data: d.data });
      if (a === nibble(ADDR.patchSelect)) {
        this.loadPatch(d.data[1] ?? 0);
        this.emit(dt1(ADDR.patchSelect, d.data));
        this.emit(dt1(ADDR.currentPatch, [0, this.patch]));
        return;
      }
      if (a === nibble(ADDR.patchWrite)) {
        const n = d.data[1] ?? -1;
        if (n >= 0 && n < NUM_PATCHES) this.storePatch(n);
        if (!this.silentCommands) this.emit(dt1(ADDR.patchWrite, d.data));
        return;
      }
      if (a === nibble(ADDR.previewMute)) {
        this.muted = d.data[0] === 1;
        return;
      }
      if (a === nibble(ADDR.exportCmd)) {
        if (d.data[0] & 0x40) this.muted = false;
        if (!this.silentCommands) this.emit(dt1(ADDR.exportCmd, d.data));
        return;
      }
      put(this.mem, d.addr, d.data); // o amp real não ecoa a própria escrita
    }
  }
}
