/// <reference types="node" />
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DAYS, FINGERINGS, NOTE_NAMES, cagedRegion, isMinorScale, parentMajor, drawFingerings, harmonicField, localDate, nextDay, parseRoutine, scale, sessionsThisWeek, streak, triadVoicings } from './model';

test('rotina: 30 min por dia e ciclo A → B → C → livre', () => {
  for (const d of ['A', 'B', 'C'] as const) assert.equal(DAYS[d].items.reduce((s, i) => s + i.minutes, 0), 30, d);
  assert.deepEqual(['A', 'B', 'C', 'L'].map((d) => nextDay(d as 'A')), ['B', 'C', 'L', 'A']);
  assert.deepEqual(['A', 'B', 'C', 'D', 'L'].map((d) => nextDay(d as 'A', { dayD: true })), ['B', 'C', 'D', 'L', 'A']);
  assert.equal(DAYS.D.items.reduce((s, i) => s + i.minutes, 0), 30);
});

test('teoria: escala, campo harmônico de Mi maior e Lá menor', () => {
  assert.deepEqual(scale(4, 'maior'), [4, 6, 8, 9, 11, 1, 3]);
  assert.deepEqual(harmonicField(4, 'maior').map((c) => `${c.degree}:${c.name}`), ['I:E', 'ii:F#m', 'iii:G#m', 'IV:A', 'V:B', 'vi:C#m', 'vii°:D#°']);
  assert.deepEqual(harmonicField(9, 'menor').map((c) => `${c.degree}:${c.name}`), ['i:Am', 'ii°:B°', '♭III:C', 'iv:Dm', 'v:Em', '♭VI:F', '♭VII:G']);
});

test('modos e pentatônicas', () => {
  // ré dórico = notas de dó maior, campo i ii ♭III IV v vi° ♭VII
  assert.deepEqual(scale(2, 'dorico').map((p) => NOTE_NAMES[p]), ['D', 'E', 'F', 'G', 'A', 'B', 'C']);
  assert.deepEqual(harmonicField(2, 'dorico').map((c) => c.degree), ['i', 'ii', '♭III', 'IV', 'v', 'vi°', '♭VII']);
  assert.deepEqual(harmonicField(7, 'mixolidio').map((c) => c.degree), ['I', 'ii', 'iii°', 'IV', 'v', 'vi', '♭VII']);
  assert.deepEqual(harmonicField(5, 'lidio').map((c) => c.degree), ['I', 'II', 'iii', '♯iv°', 'V', 'vi', 'vii']);
  assert.equal(parentMajor(2, 'dorico'), 0);
  assert.equal(parentMajor(4, 'frigio'), 0);
  assert.equal(parentMajor(9, 'penta-menor'), 0);
  assert.deepEqual(scale(9, 'penta-menor').map((p) => NOTE_NAMES[p]), ['A', 'C', 'D', 'E', 'G']);
  assert.deepEqual(scale(9, 'blues').map((p) => NOTE_NAMES[p]), ['A', 'C', 'D', 'D#', 'E', 'G']);
  assert.equal(isMinorScale('dorico'), true);
  assert.equal(isMinorScale('mixolidio'), false);
  // pentatônica menor de lá usa as regiões de lá menor
  assert.deepEqual(cagedRegion(9, 'penta-menor', 'E'), cagedRegion(9, 'menor', 'E'));
  // ré dórico: mesmas regiões de dó maior
  assert.deepEqual(cagedRegion(2, 'dorico', 'A'), cagedRegion(0, 'maior', 'A'));
});

test('tríades: Mi maior nas cordas 1-2-3, as 3 inversões', () => {
  const e = harmonicField(4, 'maior')[0];
  const v = triadVoicings(e, 0);
  // 1ª inversão (3 5 R da 3ª para a 1ª corda): G# B E = casas 1, 0, 0
  assert.ok(v.some((x) => x.inversion === 1 && x.frets.join() === '0,0,1'), JSON.stringify(v));
  // fundamental (R 3 5): E G# B = 3ª corda casa 9, 2ª casa 9, 1ª casa 7
  assert.ok(v.some((x) => x.inversion === 0 && x.frets.join() === '7,9,9'));
  // 2ª inversão (5 R 3): B E G# = casas 4, 5, 4
  assert.ok(v.some((x) => x.inversion === 2 && x.frets.join() === '4,5,4'));
  for (const x of v) assert.ok(Math.max(...x.frets) - Math.min(...x.frets) <= 4);
});

test('digitações: 24 permutações e sorteio de 2 diferentes', () => {
  assert.equal(new Set(FINGERINGS).size, 24);
  assert.equal(FINGERINGS[0], '1 2 3 4');
  assert.equal(FINGERINGS[23], '4 3 2 1');
  for (let i = 0; i < 50; i++) {
    const [a, b] = drawFingerings();
    assert.notEqual(a, b);
  }
});

test('progresso: sequência de dias, semana e arquivo estragado', () => {
  const now = new Date(2026, 11, 8, 20).getTime();
  const day = (k: number) => localDate(now - k * 86400e3);
  const log = [0, 1, 2, 4].map((k) => ({ date: day(k), day: 'A' as const, minutes: 30, done: [] }));
  assert.equal(streak(log, now), 3);
  assert.equal(streak(log.slice(1), now), 2); // hoje ainda sem sessão: conta até ontem
  assert.equal(sessionsThisWeek(log, now), 4);
  assert.equal(parseRoutine('{oops').today, 'A');
  const r = parseRoutine(JSON.stringify({ v: 1, today: 'C', plan: { key: 99, minor: true, scaleShapes: ['X', 'A'] }, bpm: { A1: 90, A2: 9999 }, log }));
  assert.equal(r.plan.scale, 'menor'); // arquivo antigo (minor: true)
  assert.equal(r.plan.dayD, true);
  assert.equal(r.today, 'C');
  assert.equal(r.plan.key, 4);
  assert.deepEqual(r.plan.scaleShapes, ['E', 'A']);
  assert.deepEqual(r.bpm, { A1: 90 });
  assert.equal(r.log.length, 4);
});

test('CAGED: regiões de Dó maior e Mi menor', async () => {
  const { cagedRegion } = await import('./model');
  // Dó maior: forma de C aberta (0–3 aprox.), A na casa 3, G ~5–8, E na 8, D ~10–13
  assert.deepEqual(cagedRegion(0, 'maior', 'C'), [0, 4]);
  assert.deepEqual(cagedRegion(0, 'maior', 'A'), [2, 6]);
  assert.deepEqual(cagedRegion(0, 'maior', 'E'), [7, 11]);
  // Mi menor, forma Em = região aberta
  assert.deepEqual(cagedRegion(4, 'menor', 'E'), [0, 3]);
  assert.deepEqual(cagedRegion(4, 'maior', 'E'), [0, 3]); // Mi maior aberto
});
