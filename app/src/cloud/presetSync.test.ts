/// <reference types="node" />
/**
 * Sincronização de presets contra um servidor falso em memória com as regras do backend
 * (backend/internal/presets/presets.go): versão +1 a cada PUT, If-Match, 409 com `current`, tombstone no DELETE,
 * PUT com a versão do tombstone traz de volta, GET ?since devolve os alterados (inclusive apagados).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AmpClient } from '../amp/client';
import { MockTransport } from '../transport/mock';
import { readPatch, withName, PatchDump } from '../amp/patch';
import { Preset } from '../amp/presets';
import { CloudError } from './client';
import {
  EMPTY_STATE, LocalLib, SyncApi, SyncState, conflictName, markLocal, parseSyncState, pendingCount, runSync,
} from './presetSync';
import type { PresetInput, RemotePreset } from './types';

let DUMP: PatchDump;
async function dump(): Promise<PatchDump> {
  if (!DUMP) {
    const amp = new AmpClient(new MockTransport(1));
    await amp.connect();
    DUMP = await readPatch(amp);
    await amp.close();
  }
  return DUMP;
}

class FakeServer implements SyncApi {
  items = new Map<string, RemotePreset>();
  clock = 1000;
  offline = false;
  calls: string[] = [];
  private tick() {
    return ++this.clock;
  }
  async listPresets(since?: number | null) {
    this.check();
    this.calls.push(`GET ${since ?? ''}`);
    const now = this.tick();
    const presets = [...this.items.values()].filter((p) => (since == null ? !p.deleted : p.updatedAt > since));
    return { presets: structuredClone(presets), now };
  }
  async putPreset(id: string, input: PresetInput, ifMatch?: number | null) {
    this.check();
    this.calls.push(`PUT ${id} ${ifMatch ?? '-'}`);
    const cur = this.items.get(id);
    if (ifMatch == null) {
      if (cur) throw new CloudError('conflict', 'preset já existe', 409, structuredClone(cur));
    } else if (!cur || cur.version !== ifMatch) {
      throw new CloudError('conflict', 'versão diferente', 409, cur ? structuredClone(cur) : undefined);
    }
    const p: RemotePreset = { ...structuredClone(input), id, version: (ifMatch ?? 0) + 1, updatedAt: this.tick(), deleted: false };
    this.items.set(id, p);
    return structuredClone(p);
  }
  async deletePreset(id: string, ifMatch: number) {
    this.check();
    this.calls.push(`DELETE ${id} ${ifMatch}`);
    const cur = this.items.get(id);
    if (!cur) throw new CloudError('not_found', 'não encontrado', 404);
    if (cur.version !== ifMatch) throw new CloudError('conflict', 'versão diferente', 409, structuredClone(cur));
    if (cur.deleted) return;
    this.items.set(id, { ...cur, version: cur.version + 1, updatedAt: this.tick(), deleted: true, dump: {} });
  }
  /** Outro aparelho (ou a CLI) mexendo direto. */
  edit(id: string, f: (p: RemotePreset) => Partial<RemotePreset>) {
    const cur = this.items.get(id)!;
    this.items.set(id, { ...cur, ...f(cur), version: cur.version + 1, updatedAt: this.tick() });
  }
  private check() {
    if (this.offline) throw new CloudError('network', 'sem rede');
  }
}

class Device implements LocalLib {
  presets: Preset[] = [];
  state: SyncState = parseSyncState(null);
  seq = 0;
  constructor(public api: SyncApi, public name = 'cel') {}
  list() {
    return this.presets;
  }
  apply(fn: (l: Preset[]) => Preset[]) {
    this.presets = fn(this.presets);
  }
  /** Mudança feita pelo usuário (como o commit do presetStore). */
  change(fn: (l: Preset[]) => Preset[]) {
    const prev = this.presets;
    this.presets = fn(prev);
    this.state = markLocal(this.state, prev, this.presets);
  }
  sync() {
    return runSync({
      api: this.api,
      local: this,
      getState: () => this.state,
      setState: (s) => (this.state = s),
      newId: () => `${this.name}-novo-${++this.seq}`,
    });
  }
  byName(n: string) {
    return this.presets.find((p) => p.name === n);
  }
}

async function preset(id: string, name: string, tag = 'Lead'): Promise<Preset> {
  return { id, name, tag, created: 1, dump: withName(await dump(), name) };
}

test('estado: arquivo ilegível ou campos ruins viram o padrão', () => {
  assert.deepEqual(parseSyncState('{oops'), EMPTY_STATE);
  const s = parseSyncState(JSON.stringify({ since: 5, known: { a: 2, b: 'x' }, pending: { a: 'put', c: 'nada' }, account: 'u' }));
  assert.deepEqual(s, { v: 1, account: 'u', since: 5, known: { a: 2 }, pending: { a: 'put' } });
});

test('nome da cópia de conflito cabe nos 16 caracteres', () => {
  assert.equal(conflictName('Lead'), 'Lead (aqui)');
  assert.equal(conflictName('Um nome bem comprido'), 'Um nome b (aqui)');
  assert.equal(conflictName('Um nome bem comprido').length, 16);
});

test('marcar: criar/editar = put; apagar o que a nuvem conhece = delete; apagar o que nunca subiu some da fila', async () => {
  const a = await preset('a', 'A');
  const b = await preset('b', 'B');
  let s: SyncState = { ...EMPTY_STATE, known: { a: 1 }, pending: {} };
  s = markLocal(s, [], [a, b]);
  assert.deepEqual(s.pending, { a: 'put', b: 'put' });
  s = markLocal(s, [a, b], [a]);
  assert.deepEqual(s.pending, { a: 'put' });
  s = markLocal(s, [a], []);
  assert.deepEqual(s.pending, { a: 'delete' });
  const same = markLocal(s, [a], [{ ...a }]);
  assert.equal(same, s, 'sem mudança de conteúdo, mesmo objeto');
});

test('primeira rodada: sobe a biblioteca local e baixa o que só está na nuvem', async () => {
  const srv = new FakeServer();
  const d = new Device(srv);
  d.presets = [await preset('local1', 'Local')];
  srv.items.set('n1', { ...(await preset('n1', 'Nuvem')), version: 3, updatedAt: 1, deleted: false });
  const r = await d.sync();
  assert.equal(r.pushed, 1);
  assert.equal(r.pulled, 1);
  assert.deepEqual(d.presets.map((p) => p.id).sort(), ['local1', 'n1']);
  assert.equal(srv.items.get('local1')!.version, 1);
  assert.deepEqual(d.state.known, { local1: 1, n1: 3 });
  assert.equal(pendingCount(d.state), 0);
  // nada mudou: a rodada seguinte não manda nada (os ecos são ignorados pela versão)
  srv.calls = [];
  await d.sync();
  assert.deepEqual(srv.calls.filter((c) => !c.startsWith('GET')), []);
});

test('dois aparelhos: edição, renomear e apagar se propagam', async () => {
  const srv = new FakeServer();
  const a = new Device(srv, 'a');
  const b = new Device(srv, 'b');
  a.change(() => []);
  const p = await preset('p1', 'Crunch');
  a.change((l) => [p, ...l]);
  await a.sync();
  await b.sync();
  assert.equal(b.byName('Crunch')?.id, 'p1');

  b.change((l) => l.map((x) => (x.id === 'p1' ? { ...x, name: 'Crunch 2' } : x)));
  await b.sync();
  assert.equal(srv.items.get('p1')!.version, 2);
  await a.sync();
  assert.equal(a.presets[0].name, 'Crunch 2');
  assert.equal(a.state.known.p1, 2);

  a.change((l) => l.filter((x) => x.id !== 'p1'));
  assert.deepEqual(a.state.pending, { p1: 'delete' });
  await a.sync();
  assert.equal(srv.items.get('p1')!.deleted, true);
  await b.sync();
  assert.equal(b.presets.length, 0);
  assert.equal(b.state.known.p1, undefined);
});

test('conflito: os dois editaram → ficam os dois, a cópia daqui com id novo e "(aqui)", enviada', async () => {
  const srv = new FakeServer();
  const a = new Device(srv, 'a');
  const b = new Device(srv, 'b');
  const p = await preset('p1', 'Lead');
  a.change(() => [p]);
  await a.sync();
  await b.sync();

  a.change((l) => l.map((x) => ({ ...x, tag: 'Crunch' })));
  b.change((l) => l.map((x) => ({ ...x, name: 'Lead B' })));
  await a.sync(); // a chega primeiro: versão 2
  const r = await b.sync(); // b descobre o conflito ao puxar
  assert.deepEqual(r.conflicts, ['Lead B (aqui)']);
  const names = b.presets.map((x) => x.name).sort();
  assert.deepEqual(names, ['Lead', 'Lead B (aqui)']);
  assert.equal(b.byName('Lead')!.id, 'p1');
  assert.equal(b.byName('Lead')!.tag, 'Crunch');
  const copy = b.byName('Lead B (aqui)')!;
  assert.notEqual(copy.id, 'p1');
  assert.ok(srv.items.get(copy.id), 'cópia enviada');
  assert.equal(pendingCount(b.state), 0);
  await a.sync();
  assert.equal(a.presets.length, 2);
});

test('conflito descoberto no PUT (409 com current) também vira cópia', async () => {
  const srv = new FakeServer();
  const a = new Device(srv, 'a');
  const p = await preset('p1', 'Solo');
  a.change(() => [p]);
  await a.sync();
  // a lista já passou; outro aparelho muda antes do PUT deste
  a.change((l) => l.map((x) => ({ ...x, tag: 'Limpo' })));
  const realList = srv.listPresets.bind(srv);
  srv.listPresets = async (since) => {
    const r = await realList(since);
    srv.edit('p1', () => ({ name: 'Solo X' }));
    return r;
  };
  const r = await a.sync();
  assert.deepEqual(r.conflicts, ['Solo (aqui)']);
  assert.equal(a.byName('Solo X')!.id, 'p1');
  assert.ok(srv.items.get(a.byName('Solo (aqui)')!.id));
});

test('apagado na nuvem × editado aqui: a edição vence e o preset volta', async () => {
  const srv = new FakeServer();
  const a = new Device(srv, 'a');
  const b = new Device(srv, 'b');
  const p = await preset('p1', 'Volta');
  a.change(() => [p]);
  await a.sync();
  await b.sync();
  b.change(() => []);
  await b.sync();
  assert.equal(srv.items.get('p1')!.deleted, true);
  a.change((l) => l.map((x) => ({ ...x, tag: 'Crunch' })));
  await a.sync();
  assert.equal(srv.items.get('p1')!.deleted, false);
  assert.equal(srv.items.get('p1')!.tag, 'Crunch');
  await b.sync();
  assert.equal(b.byName('Volta')?.tag, 'Crunch');
});

test('apagado aqui × editado na nuvem: a versão da nuvem vence e volta', async () => {
  const srv = new FakeServer();
  const a = new Device(srv, 'a');
  const p = await preset('p1', 'Fica');
  a.change(() => [p]);
  await a.sync();
  a.change(() => []);
  srv.edit('p1', () => ({ tag: 'Limpo' }));
  await a.sync();
  assert.equal(a.byName('Fica')?.tag, 'Limpo');
  assert.equal(srv.items.get('p1')!.deleted, false);
  assert.equal(pendingCount(a.state), 0);
});

test('offline: a fila fica guardada e sai quando a rede volta', async () => {
  const srv = new FakeServer();
  const a = new Device(srv, 'a');
  await a.sync();
  srv.offline = true;
  const p = await preset('p1', 'Offline');
  a.change(() => [p]);
  await assert.rejects(a.sync(), (e: unknown) => e instanceof CloudError && e.offline);
  assert.deepEqual(a.state.pending, { p1: 'put' });
  // o estado vai para o arquivo e volta igual
  a.state = parseSyncState(JSON.stringify(a.state));
  srv.offline = false;
  await a.sync();
  assert.equal(srv.items.get('p1')!.name, 'Offline');
  assert.equal(pendingCount(a.state), 0);
});

test('mudou durante o envio: continua na fila e vai de novo com a versão nova', async () => {
  const srv = new FakeServer();
  const a = new Device(srv, 'a');
  const p = await preset('p1', 'Rapido');
  a.change(() => [p]);
  const realPut = srv.putPreset.bind(srv);
  let first = true;
  srv.putPreset = async (id, input, ifMatch) => {
    const r = await realPut(id, input, ifMatch);
    if (first) {
      first = false;
      a.change((l) => l.map((x) => ({ ...x, tag: 'Crunch' })));
    }
    return r;
  };
  await a.sync();
  assert.equal(srv.items.get('p1')!.tag, 'Crunch');
  assert.equal(srv.items.get('p1')!.version, 2);
  assert.equal(pendingCount(a.state), 0);
});

test('preset incompleto vindo da nuvem é ignorado sem derrubar a rodada', async () => {
  const srv = new FakeServer();
  const a = new Device(srv, 'a');
  srv.items.set('ruim', { id: 'ruim', name: 'Ruim', tag: 'Lead', created: 1, dump: { '20 00 00 00': [1] }, version: 1, updatedAt: 1, deleted: false });
  const r = await a.sync();
  assert.equal(a.presets.length, 0);
  assert.equal(r.errors.length, 1);
});
