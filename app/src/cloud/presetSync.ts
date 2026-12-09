/**
 * Sincronização dos presets com a nuvem, sem React Native (testável com um servidor falso em memória,
 * presetSync.test.ts). O `presets.json` do celular continua sendo a cópia de trabalho; este módulo guarda à
 * parte (presets-sync.json, ver presetSyncService.ts) o que precisa para conversar com a API:
 *
 * - `since`: o `now` da última listagem (GET /v1/presets?since=).
 * - `known[id]`: a versão do servidor que o celular tem (vai no If-Match).
 * - `pending[id]`: fila offline — `put` (criado/alterado aqui) ou `delete` (apagado aqui).
 *
 * Uma rodada (`run`): 1) puxa o que mudou na nuvem e aplica (versão maior vence; apagados somem);
 * 2) envia as pendências (PUT com If-Match = versão conhecida, sem If-Match = criar; DELETE com If-Match).
 * Conflito (os dois lados mudaram o mesmo preset) → ficam os dois: o da nuvem fica com o id, o daqui vira uma
 * cópia com id novo e nome "<nome> (aqui)" e é enviado. O nome do preset tem 16 caracteres (o do amp), por isso
 * o sufixo curto em vez de "(este aparelho)".
 * Apagado na nuvem × alterado aqui → a alteração vence (o PUT com a versão do tombstone traz o preset de volta).
 * Apagado aqui × alterado na nuvem → a versão da nuvem vence (volta para a lista).
 */
import { isCompleteDump } from '../amp/patch';
import { Preset, cleanName, newId as defaultNewId } from '../amp/presets';
import { CloudError } from './client';
import type { PresetInput, PresetList, RemotePreset } from './types';

export type PendingOp = 'put' | 'delete';
export type SyncState = {
  v: 1;
  /** Conta (sub do Cognito) a que este estado se refere; outra conta = começa do zero. */
  account: string | null;
  since: number | null;
  known: Record<string, number>;
  pending: Record<string, PendingOp>;
};

export const EMPTY_STATE: SyncState = { v: 1, account: null, since: null, known: {}, pending: {} };

export function parseSyncState(text: string | null | undefined): SyncState {
  try {
    const o = text ? (JSON.parse(text) as Partial<SyncState>) : null;
    if (!o || typeof o !== 'object') return { ...EMPTY_STATE, known: {}, pending: {} };
    const known: Record<string, number> = {};
    for (const [k, v] of Object.entries(o.known ?? {})) if (typeof v === 'number' && Number.isFinite(v)) known[k] = v;
    const pending: Record<string, PendingOp> = {};
    for (const [k, v] of Object.entries(o.pending ?? {})) if (v === 'put' || v === 'delete') pending[k] = v;
    return {
      v: 1,
      account: typeof o.account === 'string' ? o.account : null,
      since: typeof o.since === 'number' && Number.isFinite(o.since) ? o.since : null,
      known,
      pending,
    };
  } catch {
    return { ...EMPTY_STATE, known: {}, pending: {} };
  }
}

export interface SyncApi {
  listPresets(since?: number | null): Promise<PresetList>;
  putPreset(id: string, input: PresetInput, ifMatch?: number | null): Promise<RemotePreset>;
  deletePreset(id: string, ifMatch: number): Promise<void>;
}

/** Biblioteca local: `apply` muda a lista atual de uma vez (sem marcar pendências: é a nuvem chegando). */
export interface LocalLib {
  list(): Preset[];
  apply(fn: (list: Preset[]) => Preset[]): void;
}

export type SyncResult = { pulled: number; pushed: number; deleted: number; conflicts: string[]; errors: string[] };

export const CONFLICT_SUFFIX = ' (aqui)';

/** Nome da cópia local num conflito: "<nome> (aqui)", cortando o nome para caber nos 16 caracteres. */
export function conflictName(name: string): string {
  const base = cleanName(name).slice(0, 16 - CONFLICT_SUFFIX.length).trim() || 'Sem nome';
  return base + CONFLICT_SUFFIX;
}

/** JSON com as chaves em ordem (o servidor pode devolver o dump em outra ordem). */
function stable(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return '{' + Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + stable(o[k])).join(',') + '}';
  }
  return JSON.stringify(v);
}

export function presetHash(p: Preset): string {
  return stable(toInput(p));
}

export function toInput(p: Preset): PresetInput {
  return {
    name: p.name,
    tag: p.tag.slice(0, 32),
    created: p.created,
    ...(p.from ? { from: p.from.slice(0, 32) } : {}),
    dump: p.dump,
  };
}

/** Preset da nuvem → preset local (null = inválido para o app: dump incompleto). */
export function fromRemote(r: RemotePreset): Preset | null {
  if (!r || typeof r.id !== 'string' || !isCompleteDump(r.dump)) return null;
  return {
    id: r.id,
    name: cleanName(r.name ?? '') || 'Sem nome',
    tag: typeof r.tag === 'string' && r.tag ? r.tag : 'Limpo',
    created: typeof r.created === 'number' ? r.created : 0,
    ...(r.from ? { from: r.from } : {}),
    dump: r.dump,
  };
}

/** Pendências causadas por uma mudança da biblioteca feita aqui (criar, editar, apagar). */
export function markLocal(state: SyncState, prev: Preset[], next: Preset[]): SyncState {
  const before = new Map(prev.map((p) => [p.id, p]));
  const after = new Map(next.map((p) => [p.id, p]));
  const pending = { ...state.pending };
  let changed = false;
  for (const [id, p] of after) {
    const old = before.get(id);
    if (!old || presetHash(old) !== presetHash(p)) {
      pending[id] = 'put';
      changed = true;
    }
  }
  for (const id of before.keys()) {
    if (after.has(id)) continue;
    changed = true;
    if (state.known[id] != null) pending[id] = 'delete';
    else delete pending[id]; // nunca foi para a nuvem: nada a apagar lá
  }
  return changed ? { ...state, pending } : state;
}

export type EngineDeps = {
  api: SyncApi;
  local: LocalLib;
  /** Estado atual (lido a cada passo: a tela pode marcar pendências no meio da rodada). */
  getState: () => SyncState;
  setState: (s: SyncState) => void;
  newId?: () => string;
};

function replaceOrAdd(list: Preset[], p: Preset): Preset[] {
  const i = list.findIndex((x) => x.id === p.id);
  if (i < 0) return [p, ...list];
  const out = list.slice();
  out[i] = p;
  return out;
}

/** O daqui vira cópia (id novo, logo depois) e o da nuvem fica no lugar com o id original. */
function splitConflict(list: Preset[], remote: Preset | null, id: string, copy: Preset): Preset[] {
  const i = list.findIndex((x) => x.id === id);
  if (i < 0) return remote ? [remote, copy, ...list] : [copy, ...list];
  const out = list.slice();
  if (remote) out.splice(i, 1, remote, copy);
  else out.splice(i, 1, copy);
  return out;
}

export async function runSync(deps: EngineDeps): Promise<SyncResult> {
  const { api, local } = deps;
  const newId = deps.newId ?? (() => defaultNewId());
  const res: SyncResult = { pulled: 0, pushed: 0, deleted: 0, conflicts: [], errors: [] };
  const st = () => deps.getState();
  const set = (f: (s: SyncState) => SyncState) => deps.setState(f(st()));
  const find = (id: string) => local.list().find((p) => p.id === id) ?? null;

  const makeCopy = (p: Preset): Preset => {
    const copy = { ...p, id: newId(), name: conflictName(p.name) };
    res.conflicts.push(copy.name);
    return copy;
  };

  // Primeira rodada (ou depois de recomeçar): o que já estava no celular e a nuvem não conhece vai para a fila.
  if (st().since == null) {
    set((s) => {
      const pending = { ...s.pending };
      for (const p of local.list()) if (s.known[p.id] == null && !pending[p.id]) pending[p.id] = 'put';
      return { ...s, pending };
    });
  }

  // 1) puxar
  const sinceAtStart = st().since;
  const page = await api.listPresets(sinceAtStart);
  for (const r of page.presets) {
    const s = st();
    const known = s.known[r.id];
    const pend = s.pending[r.id];
    if (known != null && r.version <= known) continue; // eco do que este celular mandou
    const mine = find(r.id);
    if (r.deleted) {
      if (pend === 'put' && mine) {
        // apagado lá, alterado aqui: a alteração vence (o PUT com esta versão traz de volta)
        set((x) => ({ ...x, known: { ...x.known, [r.id]: r.version } }));
        continue;
      }
      if (mine) {
        local.apply((list) => list.filter((p) => p.id !== r.id));
        res.deleted++;
      }
      set((x) => {
        const k = { ...x.known };
        const pd = { ...x.pending };
        delete k[r.id];
        delete pd[r.id];
        return { ...x, known: k, pending: pd };
      });
      continue;
    }
    const rp = fromRemote(r);
    if (!rp) {
      res.errors.push(`preset "${r.name}" da nuvem está incompleto (ignorado)`);
      set((x) => ({ ...x, known: { ...x.known, [r.id]: r.version } }));
      continue;
    }
    if (pend === 'put' && mine) {
      if (presetHash(mine) === presetHash(rp)) {
        // os dois lados iguais: nada a enviar
        local.apply((list) => replaceOrAdd(list, rp));
      } else {
        const copy = makeCopy(mine);
        local.apply((list) => splitConflict(list, rp, r.id, copy));
        set((x) => ({ ...x, pending: { ...x.pending, [copy.id]: 'put' } }));
      }
      set((x) => {
        const pd = { ...x.pending };
        delete pd[r.id];
        return { ...x, known: { ...x.known, [r.id]: r.version }, pending: pd };
      });
      res.pulled++;
      continue;
    }
    // sem pendência, ou apagado aqui e alterado lá (a versão da nuvem vence e volta)
    local.apply((list) => replaceOrAdd(list, rp));
    set((x) => {
      const pd = { ...x.pending };
      delete pd[r.id];
      return { ...x, known: { ...x.known, [r.id]: r.version }, pending: pd };
    });
    res.pulled++;
  }
  set((x) => ({ ...x, since: page.now }));

  // 2) enviar a fila
  const attempts = new Map<string, number>();
  for (let guard = 0; guard < 500; guard++) {
    const s = st();
    const id = Object.keys(s.pending).find((k) => (attempts.get(k) ?? 0) < 3);
    if (!id) break;
    attempts.set(id, (attempts.get(id) ?? 0) + 1);
    const op = s.pending[id];
    const dropPending = () =>
      set((x) => {
        const pd = { ...x.pending };
        delete pd[id];
        return { ...x, pending: pd };
      });

    if (op === 'put') {
      const p = find(id);
      if (!p) {
        dropPending();
        continue;
      }
      const sent = presetHash(p);
      try {
        const r = await api.putPreset(id, toInput(p), s.known[id]);
        set((x) => ({ ...x, known: { ...x.known, [id]: r.version } }));
        const now = find(id);
        // mudou durante o envio: fica na fila (vai de novo com a versão nova)
        if (!now || presetHash(now) === sent) dropPending();
        else attempts.delete(id);
        res.pushed++;
      } catch (e) {
        if (!(e instanceof CloudError) || e.code !== 'conflict') {
          if (e instanceof CloudError && (e.code === 'bad_request' || e.code === 'too_large')) {
            res.errors.push(`"${p.name}": ${e.message}`);
            attempts.set(id, 99); // não adianta repetir nesta rodada
            continue;
          }
          throw e;
        }
        const cur = e.current as RemotePreset | undefined;
        if (!cur || cur.id !== id) {
          // sumiu do servidor (ou sem estado atual): tenta de novo como criação
          set((x) => {
            const k = { ...x.known };
            delete k[id];
            return { ...x, known: k };
          });
          continue;
        }
        if (cur.deleted) {
          set((x) => ({ ...x, known: { ...x.known, [id]: cur.version } })); // repete trazendo de volta
          continue;
        }
        const rp = fromRemote(cur);
        set((x) => ({ ...x, known: { ...x.known, [id]: cur.version } }));
        if (rp && presetHash(rp) === presetHash(p)) {
          local.apply((list) => replaceOrAdd(list, rp));
          dropPending();
          continue;
        }
        const copy = makeCopy(p);
        local.apply((list) => splitConflict(list, rp, id, copy));
        set((x) => {
          const pd = { ...x.pending, [copy.id]: 'put' as const };
          delete pd[id];
          return { ...x, pending: pd };
        });
      }
    } else {
      const ver = s.known[id];
      if (ver == null) {
        dropPending();
        continue;
      }
      try {
        await api.deletePreset(id, ver);
        res.pushed++;
        set((x) => {
          const k = { ...x.known };
          const pd = { ...x.pending };
          delete k[id];
          delete pd[id];
          return { ...x, known: k, pending: pd };
        });
      } catch (e) {
        if (!(e instanceof CloudError) || (e.code !== 'not_found' && e.code !== 'conflict')) throw e;
        const cur = e.code === 'conflict' ? (e.current as RemotePreset | undefined) : undefined;
        const rp = cur && !cur.deleted ? fromRemote(cur) : null;
        if (rp) {
          // alterado na nuvem depois da versão que este celular tinha: a da nuvem vence e volta
          local.apply((list) => replaceOrAdd(list, rp));
          res.pulled++;
        }
        set((x) => {
          const k = { ...x.known };
          const pd = { ...x.pending };
          if (rp && cur) k[id] = cur.version;
          else delete k[id];
          delete pd[id];
          return { ...x, known: k, pending: pd };
        });
      }
    }
  }
  return res;
}

/** Quantas mudanças ainda não foram para a nuvem. */
export function pendingCount(s: SyncState): number {
  return Object.keys(s.pending).length;
}
