/// <reference types="node" />
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AmpClient } from './client';
import { MockTransport } from '../transport/mock';
import { ADDR, AMP, ampAddr, nameFromBytes, patchNameAddr } from '../protocol/katana';
import { nibble } from '../protocol/sysex';

test('cliente + amp simulado: conecta, lê, escreve, troca de patch', async () => {
  const amp = new AmpClient(new MockTransport(1));
  const id = await amp.connect();
  assert.equal(id[5], 0x41); // Roland

  assert.equal(nameFromBytes(await amp.read(patchNameAddr(2), 16)), 'Base');

  await amp.write(ampAddr(AMP.gain), [33]);
  assert.deepEqual(await amp.read(ampAddr(AMP.gain), 1), [33]);

  // leitura grande (vem em vários pedaços de 128 bytes)
  assert.equal((await amp.read([0x20, 0x00, 0x1c, 0x00], 300)).length, 300);

  const got = new Promise<number[]>((resolve) => {
    const off = amp.onNotify((a, d) => {
      if (nibble(a) === nibble(ADDR.currentPatch)) {
        off();
        resolve(d);
      }
    });
  });
  await amp.write(ADDR.patchSelect, [0, 2]);
  assert.deepEqual(await got, [0, 2]);
  assert.equal(nameFromBytes(await amp.read(ADDR.tempName, 16)), 'Base');
  await amp.close();
});

test('escrita USB travada não para a fila; ping detecta amp mudo', async () => {
  const mock = new MockTransport(1);
  const amp = new AmpClient(mock);
  await amp.connect();
  // a próxima escrita nunca termina (como um bulkTransfer preso)
  const send = mock.send.bind(mock);
  let hang = true;
  mock.send = (m: number[]) => (hang && m[6] === 0x12 ? new Promise<void>(() => undefined) : send(m));
  await assert.rejects(amp.write(ampAddr(AMP.gain), [10], 50), /tempo esgotado/);
  hang = false;
  assert.equal(await amp.ping(), 1); // a fila andou

  // amp mudo: ping rejeita
  mock.send = () => Promise.resolve();
  await assert.rejects(amp.ping(), /sem resposta/);
  await amp.close();
});
