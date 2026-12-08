/// <reference types="node" />
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ClockLog, FLAG_JUMP, FLAG_PRECISE, RATE, clickTimesNs } from './clock';
import { calibrateFromTake, detectOnsets, mapContinuous, mixProblem, takeMap } from './takeSync';

const S = 1e9;
/** Registro do player: tocando a 1× desde t0 a partir do quadro f0, âncoras a cada 1/30 s até t1. */
function playingLog(t0: number, f0: number, t1: number, speed = 1, ppm = 0): ClockLog {
  const log: ClockLog = { ns: [], frame: [], speed: [], flags: [] };
  for (let t = t0; t <= t1; t += S / 30) {
    log.ns.push(t);
    log.frame.push(f0 + ((t - t0) / S) * RATE * speed * (1 + ppm * 1e-6));
    log.speed.push(speed);
    log.flags.push(FLAG_PRECISE);
  }
  return log;
}

/** Quadro da música ouvido no quadro i da tomada, pelo mapa e velocidades (como o Mix.kt faz). */
function mapAt(map: number[], i: number, speeds: number[] = []): number {
  let k = 0;
  while (k + 1 < map.length / 2 && map[2 * (k + 1)] <= i) k++;
  const t0 = map[2 * k];
  const m0 = map[2 * k + 1];
  if (m0 < 0) return -1;
  const sp = speeds.length && speeds[k] > 0 ? speeds[k] : 1;
  if (k + 1 < map.length / 2) {
    const t1 = map[2 * k + 2];
    const m1 = map[2 * k + 3];
    if (mapContinuous(t0, m0, t1, m1, sp)) return m0 + ((i - t0) * (m1 - m0)) / (t1 - t0);
  }
  return m0 + (i - t0) * sp;
}

test('mapa da tomada: música contínua vira poucos pontos e acerta o quadro', () => {
  const t0 = 1000 * S;
  const log = playingLog(t0, 0, t0 + 70 * S, 1, 30); // relógio do áudio 30 ppm diferente
  const start = t0 + 2 * S;
  const frames = 60 * RATE;
  const end = start + 60 * S;
  const delay = 180;
  const r = takeMap(log, start, end, frames, delay);
  assert.ok(r.map.length / 2 <= 3, `pontos: ${r.map.length / 2}`);
  assert.equal(r.jumps, 0);
  assert.deepEqual(r.speeds, [1]);
  assert.equal(r.playingFraction, 1);
  // o guitarrista ouviu, no início da tomada, o quadro de 2 s − 180 ms
  assert.ok(Math.abs(r.musicStartFrame! - (2 - 0.18) * RATE * (1 + 30e-6)) < 1);
  for (const i of [0, 12345, 30 * RATE + 7, frames - 1]) {
    const want = ((start + (i / RATE) * S - delay * 1e6 - t0) / S) * RATE * (1 + 30e-6);
    assert.ok(Math.abs(mapAt(r.map, i) - want) < 1.5, `quadro ${i}: ${mapAt(r.map, i)} vs ${want}`);
  }
  assert.deepEqual(r.mapSpeeds, r.map.filter((_, k) => k % 2 === 0).map(() => 1));
  assert.equal(mixProblem(r, 0), null);
  assert.equal(mixProblem(r, 2), null); // tom mudado também mistura (Sonic no nativo)
  assert.match(mixProblem(r, 2, 0)!, /tom/); // mas não se mudou no meio da tomada
});

test('mapa da tomada: loop (salto) e pausa', () => {
  const t0 = 50 * S;
  // toca 10 s do quadro 100000, volta ao 100000 (loop) e toca mais 10 s, pausa
  const a = playingLog(t0, 100000, t0 + 10 * S);
  a.flags[a.flags.length - 1] |= FLAG_JUMP;
  const b = playingLog(t0 + 10 * S, 100000, t0 + 20 * S);
  const log: ClockLog = {
    ns: [...a.ns, ...b.ns, t0 + 20 * S],
    frame: [...a.frame, ...b.frame, b.frame[b.frame.length - 1]],
    speed: [...a.speed, ...b.speed, 0],
    flags: [...a.flags, ...b.flags, 0],
  };
  const frames = 25 * RATE;
  const r = takeMap(log, t0, t0 + 25 * S, frames, 0);
  assert.equal(r.jumps, 1);
  assert.ok(Math.abs(r.playingFraction - 0.8) < 0.01, `${r.playingFraction}`);
  assert.ok(Math.abs(mapAt(r.map, 5 * RATE) - (100000 + 5 * RATE)) < 2);
  assert.ok(Math.abs(mapAt(r.map, 15 * RATE) - (100000 + 5 * RATE)) < 2);
  assert.equal(mapAt(r.map, 22 * RATE), -1);
  // logo depois do salto (até 5 ms de erro no ponto do salto)
  assert.ok(Math.abs(mapAt(r.map, 10 * RATE + 480) - (100000 + 480)) < 250);
});

test('mapa da tomada: velocidade 0,8 com deriva vira um trecho contínuo e mistura', () => {
  const t0 = 10 * S;
  const r = takeMap(playingLog(t0, 0, t0 + 20 * S, 0.8, -40), t0 + S, t0 + 11 * S, 10 * RATE, 120);
  assert.deepEqual(r.speeds, [0.8]);
  assert.equal(r.jumps, 0);
  assert.ok(r.map.length / 2 <= 3, `pontos ${r.map.length / 2}`);
  assert.ok(r.mapSpeeds.every((v) => v === 0.8));
  for (const i of [0, 4321, 5 * RATE, 10 * RATE - 1]) {
    const want = ((S + (i / RATE) * S - 120e6) / S) * RATE * 0.8 * (1 - 40e-6);
    assert.ok(Math.abs(mapAt(r.map, i, r.mapSpeeds) - want) < 1.5, `quadro ${i}: ${mapAt(r.map, i, r.mapSpeeds)} vs ${want}`);
  }
  assert.equal(mixProblem(r, 0), null);
  assert.equal(mixProblem(r, -3), null);
  const stopped = playingLog(t0, 0, t0 + S);
  stopped.ns.push(t0 + 1.1 * S); stopped.frame.push(1.1 * RATE); stopped.speed.push(0); stopped.flags.push(0);
  assert.match(mixProblem(takeMap(stopped, t0 + 5 * S, t0 + 6 * S, RATE, 0), 0)!, /não tocou/);
});

/**
 * Envoltória (pico por 1 ms) de notas de guitarra curtas (a calibração pede nota abafada): ataque em ~2 ms,
 * decaimento de 250 ms (a anterior ainda soa), intensidade variando ±30 %, ruído de fundo.
 */
function guitarEnv(onsetsMs: number[], lenMs: number, seed = 1): number[] {
  let x = seed;
  const rnd = () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
  const env = new Array(lenMs).fill(0).map(() => 3e-5 * (0.5 + rnd()));
  onsetsMs.forEach((o, n) => {
    const amp = 0.01 * (0.7 + 0.6 * rnd());
    for (let k = Math.ceil(o); k < lenMs; k++) {
      const t = k - o;
      const a = t < 2 ? amp * (t / 2) : amp * Math.exp(-(t - 2) / 250);
      env[k] = Math.max(env[k], a * (0.9 + 0.2 * rnd()));
    }
  });
  return env;
}

test('ataques: acha as notas (mesmo com a anterior soando) e nada no silêncio', () => {
  const onsets = [500, 1167, 1833, 2500, 3167, 3833, 4500, 5167];
  const got = detectOnsets(guitarEnv(onsets, 6000), 1);
  assert.equal(got.length, onsets.length, `achou ${got.join(', ')}`);
  got.forEach((g, i) => assert.ok(Math.abs(g - onsets[i]) <= 2, `${g} vs ${onsets[i]}`));
  assert.deepEqual(detectOnsets(guitarEnv([], 3000), 1), []);
});

test('calibração: atraso das notas em relação aos cliques', () => {
  const t0 = 3000 * S;
  const log = playingLog(t0, 0, t0 + 20 * S);
  const bpm = 90;
  const beatFrame = 0.6 * RATE;
  const start = t0 + 0.2 * S;
  const frames = 10 * RATE;
  const end = start + 10 * S;
  const clicks = clickTimesNs(log, beatFrame, bpm, start, end);
  assert.equal(clicks.length, 15); // batidas de 0,6 s a 10,2 s da música
  // toca a partir do 5º clique, 190 ms depois de cada um (±6 ms), com uma nota a mais perdida no meio
  const delay = 190;
  const jitter = [3, -4, 6, -2, 0, 5, -6, 1, 2, -3];
  const notes = clicks.slice(4).map((c, i) => (c - start) / 1e6 + delay + jitter[i]);
  notes.push(notes[3] + 330);
  const env = guitarEnv(notes.sort((a, b) => a - b), 10000);
  const r = calibrateFromTake(env, 48, start, end, frames, clicks);
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(Math.abs(r.delayMs! - delay) < 4, `atraso ${r.delayMs}`);
  assert.ok(r.spreadMs! < 6);
});

test('calibração no captador: cliques fracos (−65 dBFS), sem contagem, atraso negativo', () => {
  const t0 = 4000 * S;
  const log = playingLog(t0, 0, t0 + 20 * S);
  const beatFrame = 0.6 * RATE;
  const start = t0 + 0.2 * S;
  const end = start + 9 * S;
  const clicks = clickTimesNs(log, beatFrame, 90, start, end);
  const delay = -35; // o Android supõe 150 ms de Bluetooth e o fone é mais rápido
  const env = new Array(9000).fill(0).map((_, k) => 2e-5 * (0.6 + 0.4 * Math.sin(k * 1.7) ** 2));
  for (const c of clicks) {
    const o = Math.round((c - start) / 1e6 + delay);
    for (let k = o; k < o + 25 && k < env.length; k++) env[k] = Math.max(env[k], 5.6e-4 * Math.exp(-(k - o) / 6));
  }
  const r = calibrateFromTake(env, 48, start, end, 9 * RATE, clicks, {
    skipClicks: 0, onset: { minLevel: 1e-5, aboveFloor: 6, rise: 2 }, delay: { minMs: -200, maxMs: 500 },
  });
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(Math.abs(r.delayMs! - delay) <= 2, `atraso ${r.delayMs}`);
  assert.ok(r.peakDb > -70 && r.floorDb < -90, `${r.peakDb} ${r.floorDb}`);
});

test('relógio por retas: âncoras com ruído de ±3 ms e 1º segundo estimado errado', async () => {
  const { fitClock, fittedFrameAt, fittedClickTimesNs } = await import('./clockFit');
  const t0 = 7000 * S;
  const log = playingLog(t0, 0, t0 + 60 * S, 1, -10);
  let x = 3;
  const rnd = () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648) - 0.5;
  log.frame = log.frame.map((f, i) => {
    const t = (log.ns[i] - t0) / S;
    if (t < 1) {
      log.flags[i] = 0; // estimativa: 300 ms atrasada
      return Math.max(0, f - 0.3 * RATE);
    }
    return f + rnd() * 6 * 48;
  });
  const segs = fitClock(log);
  assert.equal(segs.length, 1);
  assert.ok(segs[0].sdMs < 2.5, `dp ${segs[0].sdMs}`);
  for (const t of [0.2, 0.9, 10, 59]) {
    const want = t * RATE * (1 - 10e-6);
    assert.ok(Math.abs(fittedFrameAt(segs, t0 + t * S)! - want) < 0.5 * 48, `t=${t}: ${fittedFrameAt(segs, t0 + t * S)} vs ${want}`);
  }
  const r = takeMap(log, t0 + 0.1 * S, t0 + 50.1 * S, 50 * RATE, 0);
  assert.equal(r.jumps, 0);
  assert.ok(r.map.length / 2 <= 3, `pontos ${r.map.length / 2}`);
  const clicks = fittedClickTimesNs(segs, 0.5 * RATE, 120, t0, t0 + 10 * S);
  assert.equal(clicks.length, 20); // a grade das batidas também vale antes da batida marcada: 0; 0,5; …; 9,5 s
  assert.ok(Math.abs(clicks[1] - (t0 + 0.5 * S)) < 0.5e6);
});

test('mapa da tomada: troca de velocidade no meio vira dois trechos, sem contar salto', () => {
  const t0 = 100 * S;
  // 1,0× por 5 s, depois 1,25× (mesmo quadro, sem salto)
  const a = playingLog(t0, 0, t0 + 5 * S);
  const fEnd = 5 * RATE;
  const b = playingLog(t0 + 5 * S + S / 30, fEnd + (RATE / 30) * 1.25, t0 + 12 * S, 1.25);
  const log: ClockLog = {
    ns: [...a.ns, ...b.ns], frame: [...a.frame, ...b.frame], speed: [...a.speed, ...b.speed], flags: [...a.flags, ...b.flags],
  };
  const frames = 10 * RATE;
  const r = takeMap(log, t0 + S, t0 + 11 * S, frames, 0);
  assert.equal(r.jumps, 0);
  assert.deepEqual(r.speeds, [1, 1.25]);
  assert.ok(r.mapSpeeds.includes(1) && r.mapSpeeds.includes(1.25), `${r.mapSpeeds}`);
  // antes e depois da troca (perto da troca o relógio é a reta de cada trecho: alguns quadros)
  assert.ok(Math.abs(mapAt(r.map, 2 * RATE, r.mapSpeeds) - 3 * RATE) < 2);
  const after = mapAt(r.map, 8 * RATE, r.mapSpeeds);
  const want = fEnd + (RATE / 30) * 1.25 + (9 - 5 - 1 / 30) * RATE * 1.25;
  assert.ok(Math.abs(after - want) < 2, `${after} vs ${want}`);
  // cada ponto tem a velocidade do trecho em que está
  for (let k = 0; k < r.map.length / 2; k++) {
    const iTake = r.map[2 * k];
    assert.equal(r.mapSpeeds[k], iTake < (4 + 1 / 30) * RATE ? 1 : 1.25, `ponto ${k} (quadro ${iTake})`);
  }
  assert.equal(mixProblem(r, 0), null);
});
