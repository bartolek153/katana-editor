/// <reference types="node" />
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AmpClient } from './client';
import { MockTransport } from '../transport/mock';
import { PATCH_BLOCKS, PATCH_BYTES, dumpReader, isCompleteDump, readPatch, withName, writeTemp } from './patch';
import { loadPanel } from './panel';
import { filterPresets, parseLibrary, cleanName, Preset } from './presets';
import { AMP, ampAddr, nameFromBytes } from '../protocol/katana';
import { hex } from '../protocol/sysex';

test('blocos do patch: 86 blocos, 2649 bytes, como o BTS lê', () => {
  assert.equal(PATCH_BLOCKS.length, 86);
  assert.equal(PATCH_BYTES, 2649);
  assert.equal(hex(PATCH_BLOCKS[14].addr), '20 00 1C 00');
  assert.equal(PATCH_BLOCKS[14].size, 128);
});

test('preset: lê o patch, muda, carrega de volta e o resumo bate', async () => {
  const amp = new AmpClient(new MockTransport(1));
  await amp.connect();
  const d0 = await readPatch(amp);
  assert.ok(isCompleteDump(d0));
  const p0 = await loadPanel(dumpReader(d0));
  assert.deepEqual(p0, { ...(await loadPanel(amp)), patch: 0 }); // resumo do dump = painel lido do amp (menos o nº do canal)

  const d1 = withName(d0, 'Teste');
  assert.equal(nameFromBytes(d1[hex([0x20, 0, 0, 0])]), 'Teste');
  await amp.write(ampAddr(AMP.gain), [99]); // muda o som atual
  let n = 0;
  await writeTemp(amp, d1, () => n++);
  assert.equal(n, 86);
  assert.deepEqual(await amp.read(ampAddr(AMP.gain), 1), [d0[hex([0x20, 0, 6, 0])][AMP.gain]]);
  assert.equal(nameFromBytes(await amp.read([0x20, 0, 0, 0], 16)), 'Teste');
  await amp.close();
});

test('biblioteca: arquivo estragado não derruba, busca ignora acento', async () => {
  assert.deepEqual(parseLibrary('{oops').presets, []);
  const amp = new AmpClient(new MockTransport(1));
  await amp.connect();
  const dump = await readPatch(amp);
  await amp.close();
  const lib = parseLibrary(JSON.stringify({ view: 'list', presets: [
    { id: 'a', name: 'Limpo cristal', tag: 'Limpo', created: 1, dump },
    { id: 'b', name: 'Solo', tag: 'Lead', created: 2, dump },
    { id: 'c', name: 'quebrado', tag: 'Lead', created: 3, dump: { x: [1] } },
  ] }));
  assert.equal(lib.view, 'list');
  assert.deepEqual(lib.presets.map((p: Preset) => p.id), ['a', 'b']);
  assert.deepEqual(filterPresets(lib.presets, 'CRISTÁL', null).map((p) => p.id), ['a']);
  assert.deepEqual(filterPresets(lib.presets, '', null).map((p) => p.id), ['b', 'a']);
  assert.equal(cleanName('Ação suave número 1234'), 'Acao suave numer');
});
