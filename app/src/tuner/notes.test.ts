import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CHROMATIC,
  fromNative,
  hzToMidi,
  midiToHz,
  nearestNote,
  nearestString,
  noteName,
  splitNote,
  stringNumber,
  tuneState,
  tuningById,
  tuningFmin,
  TUNINGS,
} from './notes';
import { simulateReading } from './simulate';

const close = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

test('nomes das notas e oitavas', () => {
  assert.equal(noteName(69), 'A4');
  assert.equal(noteName(40), 'E2');
  assert.equal(noteName(64), 'E4');
  assert.equal(noteName(61), 'C#4');
  assert.equal(noteName(36), 'C2');
  assert.equal(noteName(-1), '');
  assert.deepEqual(splitNote('C#4'), { letter: 'C', sharp: true, octave: '4' });
  assert.deepEqual(splitNote('E2'), { letter: 'E', sharp: false, octave: '2' });
});

test('frequência ↔ MIDI com referência', () => {
  close(midiToHz(69), 440);
  close(midiToHz(40), 82.40689, 1e-4);
  close(hzToMidi(329.6276), 64, 1e-4);
  close(midiToHz(69, 432), 432);
  // A2 em A4 = 445 é exato na referência
  const n = nearestNote(111.25, 445);
  assert.equal(n.note, 'A2');
  close(n.cents, 0, 1e-6);
  // 10 cents acima de E2
  const e = nearestNote(midiToHz(40.1));
  assert.equal(e.note, 'E2');
  close(e.cents, 10, 1e-6);
});

test('corda mais próxima nas afinações', () => {
  const std = tuningById('standard');
  const dropD = tuningById('drop-d');
  assert.equal(nearestString(100, CHROMATIC), null);
  // E2 −20 cents na padrão: 6ª corda
  let s = nearestString(midiToHz(39.8), std)!;
  assert.equal(s.index, 0);
  assert.equal(stringNumber(s.index, std), 6);
  close(s.cents, -20, 1e-6);
  // a mesma nota no Drop D fica +180 cents acima do D2
  s = nearestString(midiToHz(39.8), dropD)!;
  assert.equal(s.index, 0);
  close(s.cents, 180, 1e-6);
  // B3 +8 cents → 2ª corda
  s = nearestString(midiToHz(59.08), std)!;
  assert.equal(stringNumber(s.index, std), 2);
  close(s.cents, 8, 1e-6);
});

test('lista de afinações: 6 cordas, da grave para a aguda, cromático primeiro', () => {
  assert.equal(TUNINGS[0].id, 'chromatic');
  for (const t of TUNINGS.slice(1)) {
    assert.equal(t.strings.length, 6, t.id);
    for (let i = 1; i < 6; i++) assert.ok(t.strings[i] > t.strings[i - 1], `${t.id} crescente`);
  }
  assert.deepEqual(tuningById('drop-c').strings.map(noteName), ['C2', 'G2', 'C3', 'F3', 'A3', 'D4']);
  assert.deepEqual(tuningById('eb').strings.map(noteName), ['D#2', 'G#2', 'C#3', 'F#3', 'A#3', 'D#4']);
  assert.equal(tuningById('nao-existe').id, 'chromatic');
  // procura até 4 semitons abaixo da corda mais grave (padrão: C2; Drop C: G#1); cromático = 50 Hz
  close(tuningFmin(tuningById('standard')), midiToHz(36), 1e-9);
  close(tuningFmin(tuningById('drop-c')), midiToHz(32), 1e-9);
  assert.equal(tuningFmin(CHROMATIC), 50);
});

test('leitura nativa e estado da agulha', () => {
  const r = fromNative({ active: 1, hz: 82.6, midi: 40, cents: 4.1, confidence: 0.97 });
  assert.equal(r.note, 'E2');
  assert.equal(r.active, true);
  assert.equal(tuneState(r), 'sharp');
  assert.equal(tuneState({ ...r, cents: -2.9 }), 'ok');
  assert.equal(tuneState({ ...r, cents: -12 }), 'flat');
  assert.equal(tuneState({ ...r, active: false }), 'none');
  assert.equal(fromNative({ active: 0, hz: 0, midi: -1, cents: 0, confidence: 0 }).note, '');
});

test('demonstração simulada: afina e fica em silêncio entre as cordas', () => {
  const std = tuningById('standard');
  assert.equal(simulateReading(0.05, std).active, false);
  const b = simulateReading(3.4, std);
  assert.equal(b.active, true);
  assert.equal(b.note, 'E2');
  assert.ok(Math.abs(b.cents) < 3, `${b.cents}`);
  assert.equal(simulateReading(3.9, std).active, false);
  assert.equal(simulateReading(4.3 + 3.4, std).note, 'A2'); // segunda corda
  assert.equal(simulateReading(3.4, std, 432).hz < simulateReading(3.4, std, 440).hz, true);
});
