/// <reference types="node" />
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AmpClient } from './client';
import { readPatch, writeTemp, withName } from './patch';
import { savePatch, saveSteps, storedAmpAddr } from './save';
import { MockTransport } from '../transport/mock';
import { ADDR, AMP, ampAddr, nameFromBytes, nameToBytes, patchNameAddr } from '../protocol/katana';
import { dt1, hex, nibble } from '../protocol/sysex';

test('PATCH_WRITE: mensagens iguais às que o BTS monta (patch_controller.js)', () => {
  const msgs = saveSteps(2, 'Base').map((s) => hex(dt1(s.addr, s.data)));
  assert.deepEqual(msgs, [
    'F0 41 10 01 05 07 12 20 00 00 00 42 61 73 65 20 20 20 20 20 20 20 20 20 20 20 20 65 F7', // nome
    'F0 41 10 01 05 07 12 7F 00 01 04 00 02 7A F7', // PATCH_WRITE 00 02
    'F0 41 10 01 05 07 12 7F 01 01 09 01 75 F7', // PREVIEW_MUTE 01
    'F0 41 10 01 05 07 12 7F 01 01 0A 40 02 33 F7', // EXPORT 40 02
    'F0 41 10 01 05 07 12 7F 00 01 00 00 02 7E F7', // PATCH_SELECT 00 02
  ]);
  assert.deepEqual(saveSteps(2, 'x').map((s) => s.wait), [false, true, false, true, false]);
});

test('nome: só ASCII, 16 caracteres, completado com espaço', () => {
  assert.equal(nameFromBytes(nameToBytes('Ação 1')), 'Ao 1');
  assert.equal(nameToBytes('12345678901234567890').length, 16);
  assert.equal(nameToBytes('').length, 16);
});

test('salvar: grava o temporário no canal, seleciona e confere', async () => {
  const mock = new MockTransport(1);
  const amp = new AmpClient(mock);
  await amp.connect();
  await amp.write(ampAddr(AMP.gain), [77]); // edição no som atual (canal 1)
  const r = await savePatch(amp, 5, 'Meu timbre');
  assert.equal(r.verified, true);
  assert.equal(r.name, 'Meu timbre');
  assert.deepEqual(await amp.read(storedAmpAddr(5, AMP.gain), 1), [77]);
  assert.equal(nameFromBytes(await amp.read(patchNameAddr(5), 16)), 'Meu timbre');
  assert.deepEqual(await amp.read(ADDR.currentPatch, 2), [0, 5]); // selecionou o canal gravado
  assert.equal(mock.muted, false); // EXPORT 40 nn desmutou
  // canal 1 continua como estava
  assert.notEqual((await amp.read(storedAmpAddr(1, AMP.gain), 1))[0], 77);
  assert.deepEqual(
    mock.log.map((l) => l.addr),
    [ADDR.editorMode, ADDR.patchWrite, ADDR.previewMute, ADDR.exportCmd, ADDR.patchSelect].map((a) => nibble(a)),
  );
  await amp.close();
});

test('salvar: amp não responde → erro, e desmuta se o EXPORT não voltar', async () => {
  const mock = new MockTransport(1);
  const amp = new AmpClient(mock);
  await amp.connect();
  mock.silentCommands = true;
  await assert.rejects(savePatch(amp, 1, 'X', 60), /não confirmou a gravação.*parece ter sido gravado/);
  assert.equal(mock.log.some((l) => l.addr === nibble(ADDR.exportCmd)), false); // parou no PATCH_WRITE

  // PATCH_WRITE responde, EXPORT não
  mock.silentCommands = false;
  const send = mock.send.bind(mock);
  mock.send = async (m: number[]) => {
    if (hex(m.slice(7, 11)) === hex([...ADDR.exportCmd])) mock.silentCommands = true;
    await send(m);
    mock.silentCommands = false;
  };
  await assert.rejects(savePatch(amp, 1, 'X', 60), /não confirmou o fim/);
  assert.equal(mock.muted, false);
  await amp.close();
});

test('reverter: selecionar de novo o mesmo canal descarta as edições', async () => {
  const amp = new AmpClient(new MockTransport(1));
  await amp.connect();
  const before = await amp.read(ampAddr(AMP.gain), 1);
  await amp.write(ampAddr(AMP.gain), [before[0] + 7]);
  await amp.write(ADDR.patchSelect, [0, 1]);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(await amp.read(ampAddr(AMP.gain), 1), before);
  await amp.close();
});

test('preset → canal: writeTemp + PATCH_WRITE grava o preset inteiro', async () => {
  const amp = new AmpClient(new MockTransport(1));
  await amp.connect();
  await amp.write(ADDR.patchSelect, [0, 2]);
  await new Promise((r) => setTimeout(r, 10));
  const dump = withName(await readPatch(amp), 'Do celular'); // som do canal 2
  await amp.write(ADDR.patchSelect, [0, 1]);
  await new Promise((r) => setTimeout(r, 10));
  await writeTemp(amp, dump);
  const r = await savePatch(amp, 6, 'Do celular');
  assert.ok(r.verified);
  assert.deepEqual(await readPatch(amp, 6), dump);
  await amp.close();
});
