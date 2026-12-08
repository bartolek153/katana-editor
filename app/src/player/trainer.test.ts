/// <reference types="node" />
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanTrainer, isLoopWrap, trainerSpeed } from './trainer';

test('treino: sobe a cada N voltas e para na meta', () => {
  const c = { start: 70, target: 100, step: 5, every: 2 };
  assert.deepEqual([0, 1, 2, 3, 4, 11, 12, 30].map((n) => trainerSpeed(c, n)), [70, 70, 75, 75, 80, 95, 100, 100]);
  // meta abaixo do começo: desacelera
  assert.equal(trainerSpeed({ start: 100, target: 80, step: 10, every: 1 }, 5), 80);
});

test('treino: volta do loop e limites', () => {
  const loop = { a: 48000, b: 48000 * 9 };
  assert.equal(isLoopWrap(48000 * 8.98, 48000 * 1.01, loop), true);
  assert.equal(isLoopWrap(48000 * 3, 48000 * 3.03, loop), false); // andando normal
  assert.equal(isLoopWrap(48000 * 6, 48000 * 5, loop), false); // seek para trás no meio
  assert.deepEqual(cleanTrainer({ start: 20, target: 300, step: 0, every: 0 }), { start: 50, target: 150, step: 1, every: 1 });
});
