/**
 * Liga a sincronização de presets (presetSync.ts) ao app: estado em `presets-sync.json`, rodada ao abrir a aba
 * Presets e 2 s depois de cada mudança, nova tentativa a cada 60 s enquanto estiver sem rede, e o estado para o
 * ícone de nuvem da aba. Sem nuvem configurada/sem login não faz nada (as pendências ficam guardadas).
 */
import { File, Paths } from 'expo-file-system';
import { useSyncExternalStore } from 'react';
import type { Preset } from '../amp/presets';
import { CloudError, describeError } from './client';
import { LocalLib, SyncState, markLocal, parseSyncState, pendingCount, runSync } from './presetSync';
import { canUseCloud, cloud, cloudStatus, refreshStatus } from './session';

const FILE = 'presets-sync.json';
const DEBOUNCE_MS = 2000;
const RETRY_MS = 60_000;

export type SyncUi =
  | { state: 'off' } // sem nuvem / sem login
  | { state: 'syncing' }
  | { state: 'ok'; at: number; note?: string }
  | { state: 'offline'; pending: number }
  | { state: 'error'; message: string; pending: number };

function file() {
  return new File(Paths.document, FILE);
}

let state: SyncState = load();
let local: LocalLib | null = null;
let ui: SyncUi = { state: 'off' };
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | null = null;
let running: Promise<void> | null = null;
let again = false;

function load(): SyncState {
  try {
    const f = file();
    return parseSyncState(f.exists ? f.textSync() : null);
  } catch (e) {
    console.log('[presets-sync] não consegui ler:', e);
    return parseSyncState(null);
  }
}

function save(s: SyncState) {
  state = s;
  try {
    const f = file();
    if (!f.exists) f.create();
    f.writeSync(JSON.stringify(s));
  } catch (e) {
    console.log('[presets-sync] não consegui salvar:', e);
  }
}

function setUi(u: SyncUi) {
  ui = u;
  listeners.forEach((l) => l());
}

export function usePresetSyncUi(): SyncUi {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    () => ui,
  );
}

/** usePresets entrega a biblioteca (lista atual + como aplicar o que vem da nuvem). */
export function attachLibrary(lib: LocalLib | null) {
  local = lib;
}

/** Mudança feita pelo usuário na biblioteca: vira pendência e agenda uma rodada. */
export function noteLocalChange(prev: Preset[], next: Preset[]) {
  const s = markLocal(state, prev, next);
  if (s !== state) {
    save(s);
    schedule(DEBOUNCE_MS);
  }
}

function schedule(ms: number) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    syncPresets().catch(() => {});
  }, ms);
}

/** Uma rodada agora (ou logo depois da que está rodando). */
export async function syncPresets(): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    try {
      do {
        again = false;
        await once();
      } while (again);
    } finally {
      running = null;
    }
  })();
  return running;
}

async function once() {
  if (cloudStatus().phase !== 'signedIn') await refreshStatus();
  const lib = local;
  if (!lib || !canUseCloud()) {
    setUi({ state: 'off' });
    return;
  }
  // outra conta (ou login novo depois de "Sair"): recomeça do zero, sobe a biblioteca local de novo
  const st = cloudStatus();
  const account = st.phase === 'signedIn' ? st.sub ?? null : null;
  if (account && state.account && state.account !== account) save({ ...parseSyncState(null), account });
  else if (account && !state.account) save({ ...state, account });

  setUi({ state: 'syncing' });
  try {
    const r = await runSync({ api: cloud, local: lib, getState: () => state, setState: save });
    const notes: string[] = [];
    if (r.conflicts.length) notes.push(`Conflito: a versão deste celular ficou como ${r.conflicts.map((n) => `“${n}”`).join(', ')}`);
    if (r.errors.length) notes.push(r.errors.join('; '));
    if (r.pulled || r.pushed || r.deleted) console.log(`[presets-sync] ok: ${r.pulled} recebidos, ${r.pushed} enviados, ${r.deleted} apagados`);
    setUi({ state: 'ok', at: Date.now(), ...(notes.length ? { note: notes.join(' · ') } : {}) });
  } catch (e) {
    console.log('[presets-sync] falhou:', describeError(e));
    const pending = pendingCount(state);
    if (e instanceof CloudError && (e.code === 'not_signed_in' || e.code === 'unauthorized')) {
      await refreshStatus();
      setUi({ state: 'error', message: 'Entre de novo na nuvem (Configurações → Nuvem).', pending });
    } else if (e instanceof CloudError && e.offline) {
      setUi({ state: 'offline', pending });
      schedule(RETRY_MS);
    } else setUi({ state: 'error', message: describeError(e), pending });
  }
}

export function syncPending(): number {
  return pendingCount(state);
}
