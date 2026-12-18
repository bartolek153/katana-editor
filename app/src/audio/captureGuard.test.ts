import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CAPTURE_DROP_WINDOW_MS, CAPTURE_DROPS_MAX, countDrop } from './captureGuard';

test('queda logo depois de ligar a captura conta; queda tardia zera', () => {
  assert.equal(countDrop(0, 1000, 1350), 1);
  assert.equal(countDrop(1, 5000, 5200), 2);
  assert.ok(countDrop(0, 5000, 5200) >= CAPTURE_DROPS_MAX);
  assert.equal(countDrop(1, 1000, 1000 + CAPTURE_DROP_WINDOW_MS + 1), 0);
  assert.equal(countDrop(1, null, 2000), 1); // 2º aviso da mesma queda não zera
});
