/**
 * Biblioteca de presets no celular: cada preset é o patch inteiro (PatchDump) + nome, estilo e origem.
 * Aqui só a lógica pura (testável); o arquivo fica em presetStore.ts.
 */
import { PatchDump, isCompleteDump } from './patch';

export const TAGS = ['Limpo', 'Crunch', 'Lead'] as const;
/** Estilo dos presets copiados dos canais do amp. */
export const TAG_CHANNEL = 'Canal';
export type View = 'grid' | 'list';

export type Preset = {
  id: string;
  name: string;
  tag: string;
  created: number; // ms
  from?: string; // ex. "A: CH1" quando veio de um canal do amp
  dump: PatchDump;
};

export type Library = { v: 1; view: View; presets: Preset[] };

export const EMPTY: Library = { v: 1, view: 'grid', presets: [] };

export function newId(now = Date.now()): string {
  return now.toString(36) + Math.random().toString(36).slice(2, 7);
}

/** Lê o JSON salvo; o que estiver estragado é descartado (sem derrubar o resto). */
export function parseLibrary(text: string | null): Library {
  if (!text) return EMPTY;
  try {
    const d = JSON.parse(text);
    const presets = Array.isArray(d?.presets)
      ? d.presets.filter(
          (p: Preset) => p && typeof p.id === 'string' && typeof p.name === 'string' && isCompleteDump(p.dump),
        )
      : [];
    return { v: 1, view: d?.view === 'list' ? 'list' : 'grid', presets };
  } catch {
    return EMPTY;
  }
}

/** Busca por nome (sem acento, sem maiúscula) e filtro de estilo; mais recentes primeiro. */
export function filterPresets(list: Preset[], q: string, tag: string | null): Preset[] {
  const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const nq = norm(q.trim());
  return list
    .filter((p) => (!tag || p.tag === tag) && (!nq || norm(p.name).includes(nq)))
    .sort((a, b) => b.created - a.created);
}

/** Tags que aparecem nos chips: as fixas + "Canal" se houver presets copiados do amp. */
export function tagChips(list: Preset[]): string[] {
  const t: string[] = [...TAGS];
  if (list.some((p) => p.tag === TAG_CHANNEL)) t.push(TAG_CHANNEL);
  return t;
}

/** Nome que o amp aceita: 16 caracteres ASCII. */
export function cleanName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\x20-\x7e]/g, '')
    .slice(0, 16)
    .trim();
}
