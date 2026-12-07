/// <reference types="node" />
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AmpClient } from './client';
import { MockTransport } from '../transport/mock';
import { readPatch } from './patch';
import { Preset, filterPresets, parseLibraryReport, removePreset } from './presets';

async function aDump() {
  const amp = new AmpClient(new MockTransport(1));
  await amp.connect();
  const d = await readPatch(amp);
  await amp.close();
  return d;
}

test('arquivo: ilegível ou sem lista é "corrupt" (guardar cópia antes de sobrescrever)', () => {
  assert.equal(parseLibraryReport('{oops').corrupt, true);
  assert.equal(parseLibraryReport('[1,2]').corrupt, true);
  assert.equal(parseLibraryReport('{"view":"list"}').corrupt, true);
  assert.deepEqual(parseLibraryReport(null), { lib: parseLibraryReport('').lib, corrupt: false, dropped: 0 });
  assert.equal(parseLibraryReport('   ').corrupt, false);
});

test('arquivo: presets inválidos descartados e contados; campos faltando ganham padrão', async () => {
  const dump = await aDump();
  const r = parseLibraryReport(JSON.stringify({ presets: [
    { id: 'a', name: 'Ação', dump }, // sem tag nem created
    { id: 'a', name: 'duplicado', tag: 'Lead', created: 5, dump },
    { id: 'b', name: 'ok', tag: 'Lead', created: 3, from: 'A: CH1', dump },
    { id: 'c', name: 'parcial', tag: 'Lead', created: 4, dump: { ...dump, '20 00 1C 00': [1, 2] } },
    null,
  ] }));
  assert.equal(r.corrupt, false);
  assert.equal(r.dropped, 3);
  assert.deepEqual(r.lib.presets.map((p) => [p.id, p.name, p.tag, p.created, p.from]), [
    ['a', 'Acao', 'Limpo', 0, undefined],
    ['b', 'ok', 'Lead', 3, 'A: CH1'],
  ]);
  assert.deepEqual(filterPresets(r.lib.presets, '', null).map((p) => p.id), ['b', 'a']); // ordem estável sem NaN
});

test('apagar + desfazer: volta só o preset apagado, no mesmo lugar', () => {
  const mk = (id: string): Preset => ({ id, name: id, tag: 'Limpo', created: 0, dump: {} });
  const list = [mk('a'), mk('b'), mk('c')];
  const r = removePreset(list, 'b');
  assert.deepEqual(r.list.map((p) => p.id), ['a', 'c']);
  // depois de apagar, outro preset foi guardado e um foi renomeado: o desfazer não pode perder isso
  const now = [mk('novo'), { ...mk('a'), name: 'A renomeado' }, mk('c')];
  const back = r.restore(now);
  assert.deepEqual(back.map((p) => p.id), ['novo', 'a', 'b', 'c']);
  assert.equal(back[1].name, 'A renomeado');
  assert.equal(r.restore(back), back); // desfazer duas vezes não duplica
  // o vizinho de baixo também sumiu: volta na posição antiga
  assert.deepEqual(r.restore([mk('a')]).map((p) => p.id), ['a', 'b']);
  assert.equal(removePreset(list, 'x').list, list);
});
