/// <reference types="node" />
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AudioLevel } from '../../modules/katana-usb';
import { bytesPerSecond, captureWarnings, formatBytes, formatClock, formatDb, holdPeaks, meterFraction, reasonText } from './meter';

test('medidor: dBFS → fração da barra', () => {
  assert.equal(meterFraction(0), 1);
  assert.equal(meterFraction(3), 1);
  assert.equal(meterFraction(-30), 0.5);
  assert.equal(meterFraction(-60), 0);
  assert.equal(meterFraction(-150), 0);
  assert.equal(meterFraction(NaN), 0);
  assert.equal(meterFraction(-20, -40), 0.5);
});

test('formatos de texto', () => {
  assert.equal(formatDb(-150), '−∞');
  assert.equal(formatDb(-12.34), '−12.3');
  assert.equal(formatDb(0.04), '0.0');
  assert.equal(formatDb(-0.04), '0.0');
  assert.equal(formatDb(0.44), '+0.4');
  assert.equal(formatClock(7.36), '0:07.3');
  assert.equal(formatClock(754.5), '12:34.5');
  assert.equal(formatClock(3723), '1:02:03');
  assert.equal(formatClock(-1), '0:00.0');
  assert.equal(formatBytes(980), '980 B');
  assert.equal(formatBytes(23.4 * 1024 * 1024), '23,4 MB');
  assert.equal(formatBytes(1.25 * 1024 ** 3), '1,25 GB');
  assert.equal(bytesPerSecond('stereo'), 384000);
  assert.equal(bytesPerSecond('stereo+dry'), 576000);
  assert.equal(bytesPerSecond('quad'), 768000);
  assert.match(reasonText('device'), /desconectado/);
});

test('pico segurado: segura, cai devagar e sobe na hora', () => {
  let h = holdPeaks(null, [-10, -20], 0);
  assert.deepEqual(h.map((x) => x.db), [-10, -20]);
  h = holdPeaks(h, [-30, -5], 1000); // canal 1 segura, canal 2 sobe
  assert.deepEqual(h.map((x) => x.db), [-10, -5]);
  h = holdPeaks(h, [-30, -30], 2000); // canal 1: 0,5 s depois do hold → caiu 10 dB
  assert.equal(h[0].db, -20);
  assert.equal(h[1].db, -5); // canal 2 ainda segurando (subiu em 1000)
  h = holdPeaks(h, [-30, -30], 10000); // caiu abaixo do nível atual → fica no atual
  assert.deepEqual(h.map((x) => x.db), [-30, -30]);
});

test('avisos da captura', () => {
  const base: AudioLevel = {
    peak: [-20, -20, -30, -30], rms: [-30, -30, -40, -40], clips: [0, 0, 0, 0], recording: false, recSeconds: 0,
    recFrames: 0, recLostFrames: 0, recPktErrors: 0, captureSeconds: 10, framesIn: 480000, packets: 80000,
    emptyPackets: 0, pktErrors: 0, xferErrors: 0, lostFrames: 0, misaligned: 0, absurd: 0, bufferMs: 4, rate: 48000.5,
  };
  assert.deepEqual(captureWarnings(base), []);
  const bad = captureWarnings({ ...base, lostFrames: 12, pktErrors: 1, rate: 47000, clips: [3, 1, 9, 9] });
  assert.equal(bad.length, 4);
  assert.match(bad[0], /12 quadros perdidos/);
  assert.match(bad[3], /4 amostras em 0 dBFS/);
  assert.deepEqual(captureWarnings({ ...base, rate: 40000, captureSeconds: 1 }), []); // começo: taxa ainda instável
});
