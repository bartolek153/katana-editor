/// <reference types="node" />
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MIN_SOUND_CONFIDENCE, PROGRESS_LATENCY_MS, START_LATENCY_MS, camPathOf, chooseVideoOffset, estimateVideoStartNs, searchWindow,
  videoJsonPathOf, videoPathOf,
} from './videoSync';

const MS = 1e6;

test('começo do vídeo: menor (chegada − duração), nunca antes de pedir', () => {
  const call = 1000 * MS;
  // 1º quadro em 1420 ms; eventos chegam com 30–90 ms de atraso
  const start = 1420 * MS;
  const marks = [
    { atNs: start + 0 * MS + 90 * MS, durationS: 0 }, // sem amostra ainda: ignorado
    { atNs: start + 500 * MS + 60 * MS, durationS: 0.5 },
    { atNs: start + 1000 * MS + 30 * MS, durationS: 1.0 },
    { atNs: start + 1500 * MS + 80 * MS, durationS: 1.5 },
  ];
  assert.equal(estimateVideoStartNs(call, marks), start + 30 * MS);
  assert.equal(estimateVideoStartNs(call, []), null);
  // evento absurdo (duração maior que o tempo desde a chamada): fica na chamada
  assert.equal(estimateVideoStartNs(call, [{ atNs: call + 100 * MS, durationS: 1 }]), call);
});

test('janela: pelo progresso é estreita e o D real cai dentro', () => {
  const call = 0;
  const videoStart = 450 * MS; // real
  const take = 600 * MS; // tomada começou 150 ms depois do 1º quadro → D = 150
  const est = videoStart + 40 * MS; // palpite 40 ms tarde
  const w = searchWindow(take, call, est);
  assert.equal(w.from, 'progresso');
  assert.ok(w.minMs <= 150 && 150 <= w.maxMs);
  assert.ok(Math.abs(w.guessMs - 150) <= Math.abs(PROGRESS_LATENCY_MS - 40) + 1e-9);
  assert.ok(w.maxMs - w.minMs <= 1200);
});

test('janela: sem progresso usa a hora da chamada e abre ±1,5 s', () => {
  const w = searchWindow(2000 * MS, 1000 * MS, null);
  assert.equal(w.from, 'chamada');
  assert.equal(w.guessMs, 1000 - START_LATENCY_MS);
  assert.equal(w.maxMs - w.minMs, 3000);
});

test('escolha: som confiável dentro da janela ganha; senão relógio', () => {
  const w = { guessMs: 120, minMs: -200, maxMs: 900, from: 'progresso' as const };
  assert.deepEqual(chooseVideoOffset(w, { offsetMs: 163.4, confidence: 0.4 }), { offsetMs: 163.4, method: 'som', confidence: 0.4 });
  assert.equal(chooseVideoOffset(w, { offsetMs: 163.4, confidence: MIN_SOUND_CONFIDENCE / 2 }).method, 'relógio');
  assert.equal(chooseVideoOffset(w, { offsetMs: 1500, confidence: 0.9 }).method, 'relógio'); // fora da janela
  assert.equal(chooseVideoOffset(w, { offsetMs: null, confidence: 0 }).offsetMs, 120);
  assert.equal(chooseVideoOffset(w, null).method, 'relógio');
});

test('nomes dos arquivos do vídeo', () => {
  const t = '/x/gravacoes/take_20261208_101500.wav';
  assert.equal(camPathOf(t), '/x/gravacoes/take_20261208_101500_cam.mp4');
  assert.equal(videoPathOf(t), '/x/gravacoes/take_20261208_101500_video.mp4');
  assert.equal(videoJsonPathOf(t), '/x/gravacoes/take_20261208_101500.video.json');
});
