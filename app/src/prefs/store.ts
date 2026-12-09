/**
 * Preferências do app num arquivo JSON (prefs.json, como o presets.json).
 * Estado único para o app todo: quem usa usePref() vê a mudança na hora.
 */
import { File, Paths } from 'expo-file-system';
import { useCallback, useSyncExternalStore } from 'react';
import { DEFAULT_PREFS, Prefs, parsePrefs } from './model';

const FILE = 'prefs.json';
let state: Prefs | null = null;
const listeners = new Set<() => void>();

function file() {
  return new File(Paths.document, FILE);
}

function current(): Prefs {
  if (state) return state;
  try {
    const f = file();
    state = f.exists ? parsePrefs(f.textSync()) : DEFAULT_PREFS;
  } catch (e) {
    console.log('[prefs] não consegui ler:', e);
    state = DEFAULT_PREFS;
  }
  return state;
}

export function setPref<K extends keyof Prefs>(key: K, value: Prefs[K]) {
  state = { ...current(), [key]: value };
  listeners.forEach((l) => l());
  try {
    const f = file();
    if (!f.exists) f.create();
    f.writeSync(JSON.stringify(state));
  } catch (e) {
    console.log('[prefs] não consegui salvar:', e);
  }
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

/** Leitura fora do React (ex. configuração da nuvem em src/cloud/session.ts). */
export function getPrefs(): Prefs {
  return current();
}

export function usePrefs(): Prefs {
  return useSyncExternalStore(subscribe, current);
}

/** Como useState, mas guardado no celular e igual em todas as telas. */
export function usePref<K extends keyof Prefs>(key: K): [Prefs[K], (v: Prefs[K]) => void] {
  const v = usePrefs()[key];
  const set = useCallback((nv: Prefs[K]) => setPref(key, nv), [key]);
  return [v, set];
}
