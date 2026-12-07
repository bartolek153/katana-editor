/// <reference types="node" />
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildModel } from './eqModel';
import { hex } from '../protocol/sysex';

test('aba EQ e mais: controles existem e caem nos endereços do mapa do BTS', () => {
  const M = buildModel();
  assert.equal(hex([...M.eq1.sw.addr]), '20 00 4C 01');
  assert.equal(hex([...M.eq1.type.addr]), '20 00 4C 02');
  assert.equal(hex([...M.eq2.pos.addr]), '20 00 4E 00');
  assert.equal(M.eq1.pages[0].length, 11); // paramétrico
  assert.equal(M.eq1.pages[1].length, 11); // GE-10 (10 bandas + LEVEL)
  assert.equal(hex([...M.eq2.pages[1][0].addr]), '20 00 56 00');
  assert.equal(hex([...M.ns.sw.addr]), '20 00 58 00');
  assert.equal(hex([...M.solo.sw.addr]), '20 00 3A 00');
  assert.equal(hex([...M.solo.dlySw.addr]), '20 00 3E 00');
  assert.equal(M.solo.eq.length, 8); // + o NÍVEL do SOLO_COM = 9 knobs na tela
  assert.equal(M.solo.dly.length, 10);
  assert.equal(hex([...M.contour.active.addr]), '20 00 40 00');
  assert.equal(hex([...M.contour.slots[2][1].addr]), '20 00 46 01');
  assert.equal(hex([...M.sr.mode.addr]), '20 00 5A 02');
  assert.equal(new Set(M.all.map((x) => x.key)).size, M.all.length); // nenhum endereço repetido
});
