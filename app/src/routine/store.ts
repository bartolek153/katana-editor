/** Progresso da rotina (routine.json, como o prefs.json): estado único, salvo a cada mudança. */
import { File, Paths } from 'expo-file-system';
import { useSyncExternalStore } from 'react';
import { EMPTY_ROUTINE, RoutineState, parseRoutine } from './model';

let state: RoutineState | null = null;
const listeners = new Set<() => void>();
const file = () => new File(Paths.document, 'routine.json');

function current(): RoutineState {
  if (state) return state;
  try {
    const f = file();
    state = f.exists ? parseRoutine(f.textSync()) : EMPTY_ROUTINE;
  } catch (e) {
    console.log('[rotina] não consegui ler:', e);
    state = EMPTY_ROUTINE;
  }
  return state;
}

export function setRoutine(fn: (s: RoutineState) => RoutineState) {
  state = fn(current());
  listeners.forEach((l) => l());
  try {
    const f = file();
    if (!f.exists) f.create();
    f.writeSync(JSON.stringify(state));
  } catch (e) {
    console.log('[rotina] não consegui salvar:', e);
  }
}

export function useRoutine(): RoutineState {
  return useSyncExternalStore((l) => {
    listeners.add(l);
    return () => void listeners.delete(l);
  }, current);
}
