/// <reference types="node" />
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AmpClient } from './client';
import { MockTransport } from '../transport/mock';
import { backupFileName, parseBackup, readBackup, writeBackupSystem } from './backup';
import { SYS_BLOCKS } from './systemModel';
import { parseAddr } from '../protocol/sysex';

test('backup: lê os 4 canais e o SYSTEM, vai e volta pelo arquivo, restaura o SYSTEM', async () => {
  const amp = new AmpClient(new MockTransport(1));
  await amp.connect();
  let last = 0;
  const b = await readBackup(amp, 'KATANA-50', (d, t) => {
    assert.ok(d >= last && d <= t);
    last = d;
  }, 1_000);
  assert.deepEqual(b.channels.map((c) => c.label), ['A: CH1', 'A: CH2', 'B: CH1', 'B: CH2']);
  assert.equal(b.system.length, SYS_BLOCKS.length);
  const back = parseBackup(JSON.stringify(b));
  assert.deepEqual(back, b);

  // muda uma configuração global no amp e restaura do backup
  const first = b.system[0];
  await amp.write(parseAddr(first.addr), first.data.map((x) => (x + 1) % 2));
  await writeBackupSystem(amp, back);
  assert.deepEqual(await amp.read(parseAddr(first.addr), first.data.length), first.data);
  await amp.close();
});

test('backup: arquivo errado ou estragado dá erro claro', () => {
  assert.throws(() => parseBackup('{x'), /JSON/);
  assert.throws(() => parseBackup('{"kind":"outra","v":1}'), /não é um backup/);
  assert.throws(() => parseBackup('{"kind":"katana-backup","v":1,"channels":[{"patch":3,"dump":{}}],"system":[]}'), /canal/);
  assert.throws(() => parseBackup('{"kind":"katana-backup","v":1,"channels":[],"system":[{"addr":"10 00 00 00","data":[200]}]}'), /configurações/);
  assert.match(backupFileName(new Date(2026, 11, 8, 14, 5).getTime()), /^katana-backup_2026-12-08_14-05\.json$/);
});
