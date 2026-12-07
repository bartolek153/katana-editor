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

/**
 * Lê o JSON salvo. O que estiver estragado é descartado sem derrubar o resto; `corrupt` (JSON ilegível)
 * e `dropped` (presets descartados) avisam quem grava o arquivo para guardar uma cópia antes de
 * sobrescrever, senão o próximo salvamento apagaria de vez o que ainda dava para recuperar.
 */
export function parseLibraryReport(text: string | null): { lib: Library; corrupt: boolean; dropped: number } {
  if (!text || !text.trim()) return { lib: EMPTY, corrupt: false, dropped: 0 };
  let d: unknown;
  try {
    d = JSON.parse(text);
  } catch {
    return { lib: EMPTY, corrupt: true, dropped: 0 };
  }
  const obj = (d && typeof d === 'object' ? d : {}) as { presets?: unknown; view?: unknown };
  if (!Array.isArray(obj.presets)) return { lib: EMPTY, corrupt: true, dropped: 0 };
  const seen = new Set<string>();
  const presets: Preset[] = [];
  for (const p of obj.presets as Partial<Preset>[]) {
    if (!p || typeof p.id !== 'string' || !p.id || seen.has(p.id) || typeof p.name !== 'string' || !isCompleteDump(p.dump)) continue;
    seen.add(p.id);
    presets.push({
      id: p.id,
      name: cleanName(p.name) || 'Sem nome',
      tag: typeof p.tag === 'string' && p.tag ? p.tag : TAGS[0],
      created: typeof p.created === 'number' && Number.isFinite(p.created) ? p.created : 0,
      ...(typeof p.from === 'string' ? { from: p.from } : {}),
      dump: p.dump,
    });
  }
  return {
    lib: { v: 1, view: obj.view === 'list' ? 'list' : 'grid', presets },
    corrupt: false,
    dropped: obj.presets.length - presets.length,
  };
}

/** Lê o JSON salvo; o que estiver estragado é descartado (sem derrubar o resto). */
export function parseLibrary(text: string | null): Library {
  return parseLibraryReport(text).lib;
}

/**
 * Tira um preset da lista e devolve como desfazer: `restore(listaAtual)` põe o preset de volta na
 * posição em que estava, sem desfazer o que mudou depois (outro preset guardado, renomeado...).
 */
export function removePreset(list: Preset[], id: string): { list: Preset[]; restore: (current: Preset[]) => Preset[] } {
  const i = list.findIndex((p) => p.id === id);
  if (i < 0) return { list, restore: (current) => current };
  const removed = list[i];
  const after = list[i + 1]?.id;
  return {
    list: list.filter((p) => p.id !== id),
    restore(current) {
      if (current.some((p) => p.id === id)) return current;
      const j = after ? current.findIndex((p) => p.id === after) : -1;
      const at = j >= 0 ? j : Math.min(i, current.length);
      return [...current.slice(0, at), removed, ...current.slice(at)];
    },
  };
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
