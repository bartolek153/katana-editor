/** Tipos de efeito por seção, com pedal de referência, cor e ícone (effects.json, de data/pedais.json). */
import effectsJson from '../data/effects.json';
import { ICONS } from '../data/icons';

export type EffectType = { value: number; name: string; ref: string | null; color: string; icon: string };

const EFFECTS = effectsJson as Record<string, EffectType[]>;

export type FxKey = 'booster' | 'mod' | 'fx' | 'delay' | 'reverb';
export type PedalKey = FxKey | 'pedalfx';
export const FX_KEYS: FxKey[] = ['booster', 'mod', 'fx', 'delay', 'reverb'];

const ENUM: Record<FxKey, string> = {
  booster: 'BOOSTER_TYPE', mod: 'FX_TYPE', fx: 'FX_TYPE', delay: 'DELAY_TYPE', reverb: 'REVERB_TYPE',
};

/** PEDAL FX tem 3 tipos próprios (0 PEDAL WAH, 1 PEDAL BEND, 2 WAH 95E), que também existem no FX_TYPE. */
const PEDALFX_NAMES = ['PEDAL WAH', 'PEDAL BEND', 'WAH 95E'];

export function typesOf(key: PedalKey): EffectType[] {
  if (key === 'pedalfx') {
    return PEDALFX_NAMES.map((n, i) => ({ ...EFFECTS.FX_TYPE.find((t) => t.name === n)!, value: i }));
  }
  return EFFECTS[ENUM[key]];
}

export function typeOf(key: PedalKey, value: number): EffectType | undefined {
  return typesOf(key).find((t) => t.value === value);
}

export function iconSvg(t: EffectType | undefined): string | null {
  return t ? ICONS[t.icon] ?? null : null;
}

export const SECTION_LABEL: Record<PedalKey | 'amp', string> = {
  pedalfx: 'PEDAL FX', booster: 'BOOSTER', mod: 'MOD', fx: 'FX', delay: 'DELAY', reverb: 'REVERB', amp: 'AMP',
};

/** Nomes da chain do BTS -> blocos da pedalboard (FV, S/R e DELAY2 ficam de fora). */
export const CHAIN_BLOCK: Record<string, PedalKey | 'amp' | undefined> = {
  'PEDAL FX': 'pedalfx', BOOSTER: 'booster', MOD: 'mod', FX: 'fx', AMP: 'amp', DELAY: 'delay', REVERB: 'reverb',
};
