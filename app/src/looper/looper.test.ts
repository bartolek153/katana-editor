/// <reference types="node" />
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ClockLog, FLAG_JUMP, FLAG_PRECISE } from '../player/clock';
import { fitClock } from '../player/clockFit';
import {
  DEFAULT_SETTINGS, LoopLayer, RATE, addLayer, barBeat, countInFrames, countInStart, beatPeriod, effectiveGains, filesToDelete, freeLoopFrames,
  loopFrames, newSession, parseSession, redoLayer, removeLayer, undoLayer,
} from './model';
import {
  NO_DATA, NO_LIMIT, findPass, freeHeardMap, freeStartFrame, heardFrameNow, heardMapFromLog, maxTakeFrame, passHeardMap,
  takeFrameAt, takeMapFromHeard,
} from './align';
import { EMPTY_PLAN, arm, dueCuts, lastCut, onPass, punch, status } from './machine';

// ---------------- tamanho do loop, contagem ----------------

test('tamanho do loop em compassos e contagem', () => {
  assert.equal(loopFrames({ bpm: 100, beatsPerBar: 4, bars: 4 }), 16 * 28800);
  assert.equal(loopFrames({ bpm: 120, beatsPerBar: 3, bars: 2 }), 6 * 24000);
  // BPM que não dá quadro inteiro: arredonda para baixo (a batida 1 seguinte fica fora do loop)
  const L = loopFrames({ bpm: 110, beatsPerBar: 4, bars: 4 });
  assert.equal(L, 418909);
  assert.ok(16 * ((RATE * 60) / 110) >= L);
  assert.equal(countInFrames({ bpm: 100, beatsPerBar: 4 }), 4 * 28800);
  assert.equal(countInFrames({ bpm: 90, beatsPerBar: 3 }), 96000);
  // contagem: o player começa na batida 1 do último compasso (nunca depois dela)
  for (const bpm of [100, 110, 97, 133]) {
    const st = { bpm, beatsPerBar: 4, bars: 4 };
    const start = countInStart(st);
    assert.ok(start <= 12 * beatPeriod(bpm) && 12 * beatPeriod(bpm) - start < 1, `bpm ${bpm}`);
    assert.ok(start < loopFrames(st));
  }
  assert.equal(countInStart({ bpm: 120, beatsPerBar: 4, bars: 1 }), 0); // 1 compasso: a contagem é a volta inteira
  assert.equal(freeLoopFrames(1e9, 1e9 + 3.5e9), 168000);
  assert.equal(freeLoopFrames(1e9, 1e9 + 0.1e9), RATE / 2); // mínimo 0,5 s
});

test('compasso e batida da posição', () => {
  const s = { bpm: 120, beatsPerBar: 4 };
  assert.deepEqual(barBeat(0, s), { bar: 1, beat: 1 });
  assert.deepEqual(barBeat(24000 * 5 + 10, s), { bar: 2, beat: 2 });
  assert.deepEqual(barBeat(24000 * 4 - 1, s), { bar: 1, beat: 4 });
});

// ---------------- camadas: ganhos, desfazer/refazer ----------------

const layer = (n: number, over: Partial<LoopLayer> = {}): LoopLayer => ({
  id: `l${n}`, n, file: `layer_l${n}.wav`, createdAt: n, gain: 1, muted: false, solo: false, timbre: null,
  src: { take: `rec_${n}.wav`, takeStartNs: 0, takeFrames: 0, takeEndNs: 0, heard: [0, 0], delayMs: 0, nudgeMs: 0, punchNs: null, output: 'x', outputLabel: 'x', calibrated: true },
  ...over,
});

test('ganho efetivo: volume, mudo e solo', () => {
  assert.deepEqual(effectiveGains([layer(1, { gain: 0.5 }), layer(2, { muted: true }), layer(3)]), [0.5, 0, 1]);
  assert.deepEqual(effectiveGains([layer(1), layer(2, { solo: true }), layer(3, { solo: true, gain: 0.8 })]), [0, 1, 0.8]);
  // solo numa camada muda não cala as outras
  assert.deepEqual(effectiveGains([layer(1), layer(2, { solo: true, muted: true })]), [1, 0]);
});

test('desfazer e refazer a última camada; camada nova limpa o refazer', () => {
  let s = newSession(DEFAULT_SETTINGS, 0);
  for (const n of [1, 2, 3]) s = addLayer(s, layer(n)).session;
  let u = undoLayer(s);
  assert.equal(u.layer?.id, 'l3');
  u = undoLayer(u.session);
  assert.equal(u.layer?.id, 'l2');
  assert.deepEqual(u.session.layers.map((l) => l.id), ['l1']);
  assert.deepEqual(u.session.redo.map((l) => l.id), ['l3', 'l2']);
  const r = redoLayer(u.session);
  assert.equal(r.layer?.id, 'l2');
  assert.deepEqual(r.session.layers.map((l) => l.id), ['l1', 'l2']);
  // camada nova: o refazer (l3) é descartado e os arquivos dele podem ser apagados
  const a = addLayer(r.session, layer(4));
  assert.deepEqual(a.dropped.map((l) => l.id), ['l3']);
  assert.deepEqual(a.session.redo, []);
  assert.deepEqual(filesToDelete(a.session, a.dropped), ['layer_l3.wav', 'rec_3.wav']);
  assert.equal(a.session.nextN, 5);
  // nada para desfazer
  assert.equal(undoLayer(newSession()).layer, null);
});

test('arquivos: tomada crua usada por outra camada não é apagada', () => {
  let s = newSession(DEFAULT_SETTINGS, 0);
  s = addLayer(s, layer(1, { src: { ...layer(1).src!, take: 'rec_1.wav' } })).session;
  s = addLayer(s, layer(2, { src: { ...layer(2).src!, take: 'rec_1.wav' } })).session; // enfileiradas, mesma tomada
  const r = removeLayer(s, 'l2');
  assert.deepEqual(filesToDelete(r.session, r.dropped), ['layer_l2.wav']);
});

test('session.json: ida e volta; camadas inválidas ficam de fora', () => {
  let s = newSession({ ...DEFAULT_SETTINGS, bpm: 87, mode: 'free' }, 5);
  s = { ...addLayer({ ...s, length: 123456 }, layer(1, { gain: 0.7 })).session };
  const back = parseSession(JSON.stringify(s));
  assert.deepEqual(back, s);
  const bad = JSON.parse(JSON.stringify(s));
  bad.layers.push({ id: 'x', file: '../fora.wav' }, null, { id: 'y' });
  bad.settings.bpm = 9999;
  const p = parseSession(JSON.stringify(bad));
  assert.equal(p.layers.length, 1);
  assert.equal(p.settings.bpm, 300);
  assert.throws(() => parseSession('{"version":9}'));
});

// ---------------- alinhamento ----------------

/**
 * Registro do player tocando o loop de L quadros: começa em `startFrame` no instante `t0`, âncoras a 30 Hz,
 * cada volta com o salto registrado no instante exato. `ppm` = relógio do áudio um pouco rápido.
 */
function loopLog(t0: number, L: number, startFrame: number, seconds: number, ppm = 0, pauseAt?: [number, number]): ClockLog {
  const log: ClockLog = { ns: [], frame: [], speed: [], flags: [] };
  const add = (t: number, f: number, s: number, fl: number) => {
    log.ns.push(t); log.frame.push(f); log.speed.push(s); log.flags.push(fl);
  };
  const rate = (RATE * (1 + ppm)) / 1e9; // quadros por ns
  let t = t0;
  let f = startFrame;
  const end = t0 + seconds * 1e9;
  const tick = 1e9 / 30;
  add(t, f, 1, FLAG_PRECISE);
  while (t < end) {
    if (pauseAt && t >= pauseAt[0] && t < pauseAt[0] + tick) {
      add(t, f, 0, FLAG_PRECISE); // pausa
      t += pauseAt[1];
      add(t, f, 1, FLAG_PRECISE); // volta a tocar do mesmo ponto
      continue;
    }
    const tn = t + tick;
    const fn = f + tick * rate;
    if (fn >= L) {
      const at = t + (L - f) / rate;
      add(at, L, 0, FLAG_JUMP | FLAG_PRECISE);
      add(at, 0, 1, FLAG_PRECISE);
      f = (tn - at) * rate;
    } else f = fn;
    t = tn;
    add(t, f, 1, FLAG_PRECISE);
  }
  return log;
}

test('acha a volta e o instante em que a posição 0 saiu (com contagem antes)', () => {
  const L = 2 * RATE; // 2 s
  const C = RATE / 2; // contagem de 0,5 s: começa em L − C
  const t0 = 1e12;
  const log = loopLog(t0, L, L - C, 7);
  const segs = fitClock(log);
  const wrap1 = t0 + 0.5e9; // fim da contagem
  const p1 = findPass(segs, wrap1 + 20e6, L)!;
  assert.ok(Math.abs(p1.startNs - wrap1) < 0.05e6, `início ${(p1.startNs - wrap1) / 1e6} ms`);
  const p2 = findPass(segs, wrap1 + 2e9, L)!;
  assert.ok(Math.abs(p2.startNs - (wrap1 + 2e9)) < 0.05e6);
  assert.notEqual(p1.seg, p2.seg);
  // o trecho da contagem não é uma volta inteira
  assert.equal(findPass(segs, t0 - 1.5e9, L), null);
  // longe de qualquer volta
  assert.equal(findPass(segs, t0 + 60e9, L), null);
});

test('mapa posição → quadro da tomada: atraso, deriva da captura, fim da volta', () => {
  const L = 2 * RATE;
  const t0 = 1e12;
  const log = loopLog(t0, L, 0, 5, 20e-6); // áudio do celular 20 ppm rápido
  const wrap = t0 + (L / (RATE * (1 + 20e-6))) * 1e9;
  const m = heardMapFromLog(log, wrap, L)!;
  assert.ok(Math.abs(m.startNs - wrap) < 0.05e6);
  // ouviu p em wrap + p/(taxa do celular)
  for (let k = 0; k < m.heard.length; k += 2) {
    const want = wrap + (m.heard[k] / (RATE * (1 + 20e-6))) * 1e9;
    assert.ok(Math.abs(m.heard[k + 1] - want) < 0.05e6, `p=${m.heard[k]}`);
  }
  assert.equal(m.heard[m.heard.length - 2], L);
  // tomada: começou 1 s antes da volta, captura 10 ppm lenta
  const take = { startNs: wrap - 1e9, frames: 10 * RATE, endNs: wrap - 1e9 + (10 * RATE * 1e9) / (RATE * (1 - 10e-6)) };
  const map = takeMapFromHeard(m.heard, 150, take);
  const i0 = map[1];
  const want0 = (1e9 + 150e6) * ((RATE * (1 - 10e-6)) / 1e9);
  assert.ok(Math.abs(i0 - want0) < 2, `i0 ${i0} ≠ ${want0}`);
  // a volta inteira ocupa ~L quadros da tomada (1 + 20 ppm do celular − 10 ppm da captura)
  const span = map[map.length - 1] - map[1];
  assert.ok(Math.abs(span - L * (1 - 30e-6)) < 1, `span ${span}`);
  // Parar: limite em quadros da tomada
  assert.equal(maxTakeFrame(take, null), NO_LIMIT);
  assert.ok(Math.abs(maxTakeFrame(take, wrap) - takeFrameAt(take, wrap)) < 1e-9);
});

test('volta com pausa no meio continua no trecho seguinte', () => {
  const L = 2 * RATE;
  const t0 = 1e12;
  // começa no 0; pausa 300 ms em t0 + 1 s (posição ~1 s)
  const log = loopLog(t0, L, 0, 4, 0, [t0 + 1e9, 0.3e9]);
  const segs = fitClock(log);
  const p = findPass(segs, t0, L)!;
  const heard = passHeardMap(segs, p.seg, L);
  const at = (frame: number) => heard[heard.indexOf(frame) + 1];
  assert.ok(Math.abs(at(4800) - (t0 + 0.1e9)) < 0.1e6);
  // depois da pausa a posição 1,5 s saiu 300 ms mais tarde
  assert.ok(Math.abs(at(72000) - (t0 + 1.8e9)) < 2e6, `${(at(72000) - t0) / 1e6} ms`);
});

test('mapa: posição não tocada vira NO_DATA', () => {
  const take = { startNs: 0, frames: RATE, endNs: 1e9 };
  assert.deepEqual(takeMapFromHeard([0, 0.5e9, 4800, -1], 0, take), [0, RATE / 2, 4800, NO_DATA]);
});

test('loop livre: 1ª camada pelo instante do REC e começo da volta seguinte no tempo', () => {
  const L = 3 * RATE;
  const t0 = 5e12;
  const heard = freeHeardMap(t0, L);
  const take = { startNs: t0 - 0.01e9, frames: 4 * RATE, endNs: t0 - 0.01e9 + 4e9 };
  const map = takeMapFromHeard(heard, 0, take);
  assert.ok(Math.abs(map[1] - 480) < 1e-6);
  assert.ok(Math.abs(map[3] - (480 + L)) < 1e-6);
  // fechou em t1; o player começa 40 ms depois com 150 ms de atraso de saída → posição 190 ms
  assert.equal(freeStartFrame(t0 + 3.04e9, t0 + 3e9, 150, L), Math.round(0.19 * RATE));
  assert.equal(freeStartFrame(0, 0, 4000, L), Math.round(1 * RATE)); // dá a volta
  assert.equal(heardFrameNow(L - 100, 0, 10e6, true, L), 380); // 10 ms depois: passou do fim
  assert.equal(heardFrameNow(500, 0, 1e9, false, L), 500);
});

// ---------------- agenda das camadas ----------------

test('agenda: arma para a volta seguinte, recorta depois do fim + atraso + folga', () => {
  let p = arm(EMPTY_PLAN, 'a', 3, 200);
  assert.equal(p.pending[0].pass, 4);
  assert.deepEqual(status(p, 3), { recording: null, armed: p.pending[0], queued: 1 });
  p = onPass(p, 4, 10e9); // começou a volta 4: gravando
  assert.equal(p.pending[0].endNs, null);
  assert.equal(status(p, 4).recording?.id, 'a');
  // enfileira a próxima durante a gravação
  p = arm(p, 'b', 4, 200);
  assert.equal(p.pending[1].pass, 5);
  p = onPass(p, 5, 12e9);
  assert.equal(p.pending[0].endNs, 12e9);
  assert.deepEqual(dueCuts(p, 12e9 + 499e6), []);
  assert.deepEqual(dueCuts(p, 12e9 + 500e6).map((l) => l.id), ['a']);
  assert.equal(lastCut(p, 'a'), false); // "b" ainda grava: a tomada continua
  p = { pending: p.pending.filter((l) => l.id !== 'a') };
  p = onPass(p, 6, 14e9);
  assert.equal(lastCut(p, 'b'), true);
});

test('agenda: Parar termina a camada da volta atual e cancela as da fila', () => {
  let p = arm(EMPTY_PLAN, 'a', 0, 100, 1); // 1ª camada depois da contagem
  p = arm(p, 'b', 0, 100);
  assert.equal(p.pending[1].pass, 2);
  p = onPass(p, 1, 5e9);
  const r = punch(p, 6e9, 1);
  assert.deepEqual(r.cancelled.map((l) => l.id), ['b']);
  assert.equal(r.plan.pending.length, 1);
  assert.equal(r.plan.pending[0].punchNs, 6e9);
  assert.equal(r.plan.pending[0].endNs, 6e9);
  // Parar com a camada só armada: cancela, nada a recortar
  const q = punch(arm(EMPTY_PLAN, 'c', 2, 0), 1e9, 2);
  assert.deepEqual(q.plan.pending, []);
  assert.equal(q.cancelled[0].id, 'c');
});
