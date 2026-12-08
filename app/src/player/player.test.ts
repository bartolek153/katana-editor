/// <reference types="node" />
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  EMPTY_LIBRARY, addSong, cleanTitle, findDuplicate, formatBytes, formatTime, looksLikeAudio, parseFileName,
  parseMusicLibrary, removeSong, searchSongs, songFromImport, updateSong, ImportInfo,
} from './library';
import { estimateDelay, median, pairClicksWithNotes } from './calibration';
import {
  ClockLog, FLAG_JUMP, FLAG_PRECISE, beatFrames, captureToMusicFrame, clickTimesNs, msToFrames, musicFrameAt, nsOfMusicFrame,
} from './clock';

// ---------------- biblioteca ----------------

const info = (over: Partial<ImportInfo> = {}): ImportInfo => ({
  file: 'abc.mp3', sourceName: 'Stevie Ray Vaughan - Pride and Joy (Backing Track) [a1B2c3D4e5F].mp3', mime: 'audio/mpeg',
  bytes: 1234, title: null, artist: null, album: null, durationMs: 215000.4, ...over,
});

test('nome do arquivo: limpa e separa artista/título', () => {
  assert.equal(cleanTitle('Pride and Joy (Official Video) [dQw4w9WgXcQ].webm'), 'Pride and Joy');
  assert.equal(cleanTitle('blues_jam_in_A.mp3'), 'blues jam in A');
  assert.equal(cleanTitle('Song (Lyrics).m4a'), 'Song');
  assert.equal(cleanTitle('Slow Blues Backing Track (A).mp3'), 'Slow Blues Backing Track (A)'); // tom fica
  assert.deepEqual(parseFileName('SRV – Texas Flood.flac'), { artist: 'SRV', title: 'Texas Flood' });
  assert.deepEqual(parseFileName('jam-track.mp3'), { artist: null, title: 'jam-track' });
});

test('música importada: metadados primeiro, depois o nome do arquivo', () => {
  const a = songFromImport(info(), 1000, 'x');
  assert.equal(a.title, 'Pride and Joy (Backing Track)');
  assert.equal(a.artist, 'Stevie Ray Vaughan');
  assert.equal(a.durationMs, 215000);
  assert.equal(a.added, 1000);
  const b = songFromImport(info({ title: 'Pride & Joy', artist: null }), 1000, 'y');
  assert.equal(b.title, 'Pride & Joy');
  assert.equal(b.artist, null); // título veio do arquivo: não inventa artista pelo nome
  const c = songFromImport(info({ title: '  ', artist: 'SRV', durationMs: null }), 1000, 'z');
  assert.equal(c.title, 'Pride and Joy (Backing Track)');
  assert.equal(c.artist, 'SRV');
  assert.equal(c.durationMs, null);
});

test('biblioteca: adicionar, duplicata, editar, apagar, buscar, salvar/ler', () => {
  let lib = EMPTY_LIBRARY;
  const s1 = songFromImport(info(), 1000, 's1');
  const s2 = songFromImport(info({ file: 'def.m4a', sourceName: 'Ácido Blues.m4a', bytes: 99 }), 2000, 's2');
  lib = addSong(addSong(lib, s1), s2);
  assert.equal(lib.songs.length, 2);
  assert.equal(findDuplicate(lib, { sourceName: s1.sourceName, bytes: 1234 })?.id, 's1');
  assert.equal(findDuplicate(lib, { sourceName: s1.sourceName, bytes: 1 }), null);
  assert.deepEqual(searchSongs(lib, 'acido').map((s) => s.id), ['s2']);
  assert.deepEqual(searchSongs(lib, 'stevie').map((s) => s.id), ['s1']);
  assert.deepEqual(searchSongs(lib, '').map((s) => s.id), ['s2', 's1']);
  lib = updateSong(lib, 's1', { bpm: 120, loop: { a: 48000, b: 96000 }, title: '  ' });
  const back = parseMusicLibrary(JSON.stringify(lib));
  assert.deepEqual(back, lib);
  assert.equal(back.songs.find((s) => s.id === 's1')?.title, 'Pride and Joy (Backing Track)'); // título vazio não apaga
  lib = removeSong(lib, 's2');
  assert.deepEqual(lib.songs.map((s) => s.id), ['s1']);
});

test('biblioteca: JSON estragado não derruba o resto', () => {
  assert.deepEqual(parseMusicLibrary(null), EMPTY_LIBRARY);
  assert.deepEqual(parseMusicLibrary('{x'), EMPTY_LIBRARY);
  const lib = parseMusicLibrary(JSON.stringify({ v: 1, songs: [{ id: 'a' }, { id: 'b', file: 'b.mp3', title: 'B', loop: { a: 5, b: 2 } }, null] }));
  assert.equal(lib.songs.length, 1);
  assert.equal(lib.songs[0].loop, null); // loop invertido descartado
  assert.equal(lib.songs[0].sourceName, 'b.mp3');
});

test('formatos', () => {
  assert.equal(formatTime(83456), '1:23');
  assert.equal(formatTime(3723000), '1:02:03');
  assert.equal(formatTime(null), '–:––');
  assert.equal(formatBytes(4_200_000), '4,2 MB');
  assert.equal(formatBytes(800), '1 kB');
  assert.ok(looksLikeAudio('x.opus', null));
  assert.ok(looksLikeAudio(null, 'video/mp4'));
  assert.ok(!looksLikeAudio('x.pdf', 'application/pdf'));
});

// ---------------- calibração ----------------

test('calibração: mediana, notas perdidas e fora da curva', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  const clicks = [0, 500, 1000, 1500, 2000, 2500, 3000, 3500];
  // atraso ~210 ms; nota repetida (1720) que não serve ao clique de 2000 (antes dele) → clique perdido;
  // erro grosseiro no clique de 2500 (+330) → descartado; nota solta no fim (9999) ignorada
  const notes = [212, 705, 1208, 1711, 1720, 2830, 3209, 3712, 9999];
  const r = estimateDelay(clicks, notes);
  assert.ok(r.ok);
  assert.equal(r.missed, 1);
  assert.deepEqual(r.discarded, [330]);
  assert.equal(r.delayMs, 210);
  assert.ok((r.spreadMs ?? 99) < 5);
});

test('calibração: pareamento usa cada nota uma vez e respeita a janela', () => {
  assert.deepEqual(pairClicksWithNotes([0, 100], [50, 60], -10, 80), [50, null]); // 60 − 100 = −40: antes da janela
  assert.deepEqual(pairClicksWithNotes([0, 1000], [1500], -80, 600), [null, 500]);
  const r = estimateDelay([0, 500, 1000, 1500], [900]);
  assert.equal(r.ok, false);
  assert.equal(r.delayMs, null);
  assert.equal(estimateDelay([0], []).delayMs, null);
});

// ---------------- relógio ----------------

const S = 1e9;
function log(rows: [number, number, number, number?][]): ClockLog {
  return { ns: rows.map((r) => r[0]), frame: rows.map((r) => r[1]), speed: rows.map((r) => r[2]), flags: rows.map((r) => r[3] ?? FLAG_PRECISE) };
}

test('relógio: interpola entre âncoras, extrapola depois da última', () => {
  const l = log([
    [10 * S, 0, 1],
    [11 * S, 48010, 1], // relógio do áudio 10 quadros/s mais rápido: a interpolação absorve
  ]);
  assert.equal(musicFrameAt(l, 9 * S), null);
  assert.equal(musicFrameAt(l, 10 * S), 0);
  assert.equal(musicFrameAt(l, 10.5 * S), 24005);
  assert.equal(musicFrameAt(l, 12 * S), 48010 + 48000);
  assert.equal(nsOfMusicFrame(l, 24005), 10.5 * S);
  assert.equal(captureToMusicFrame(l, 10.7 * S, 200), musicFrameAt(l, 10.5 * S));
});

test('relógio: velocidade, pausa, seek e volta do loop', () => {
  const l = log([
    [0, 1000, 0.5], // 50 %: 24 000 quadros da música por segundo
    [1 * S, 25000, 0.5],
    [2 * S, 49000, 0, FLAG_PRECISE], // pausou
    [5 * S, 49000, 0, FLAG_JUMP], // seek para 96 000 (antes) → aqui a âncora do seek
    [5 * S, 96000, 0, FLAG_JUMP],
    [6 * S, 96000, 1],
    [7 * S, 144000, 1, FLAG_PRECISE | FLAG_JUMP], // fim do loop (B = 144 000)…
    [7 * S, 120000, 1], // …volta para A = 120 000 no mesmo instante
    [8 * S, 168000, 1],
  ]);
  assert.equal(musicFrameAt(l, 0.5 * S), 13000);
  assert.equal(musicFrameAt(l, 3 * S), 49000); // pausado
  assert.equal(musicFrameAt(l, 5.5 * S), 96000); // seek, ainda sem tocar
  assert.equal(musicFrameAt(l, 6.5 * S), 120000);
  assert.equal(musicFrameAt(l, 7 * S), 120000); // no instante do salto vale o depois
  assert.equal(musicFrameAt(l, 7.25 * S), 132000);
  // 130 000 toca duas vezes: antes e depois da volta do loop
  const first = nsOfMusicFrame(l, 130000);
  assert.ok(first != null && Math.abs(first - (6 * S + (34000 / 48000) * S)) < 1);
  const second = nsOfMusicFrame(l, 130000, 7 * S);
  assert.ok(second != null && Math.abs(second - (7 * S + (10000 / 48000) * S)) < 1);
  assert.equal(nsOfMusicFrame(l, 60000), null); // pulado pelo seek
});

test('relógio: instantes dos cliques para a calibração', () => {
  assert.deepEqual(beatFrames(1000, 120, 0, 100000), [1000, 25000, 49000, 73000, 97000]);
  const l = log([[0, 0, 1], [10 * S, 480000, 1]]);
  const t = clickTimesNs(l, 0, 60, 0.5 * S, 4.5 * S); // 60 BPM: 1 por segundo
  assert.deepEqual(t.map((x) => Math.round(x / 1e6)), [1000, 2000, 3000, 4000]);
  assert.equal(msToFrames(1000), 48000);
});

test('corte: música nova com batida deslocada e loop só se couber', async () => {
  const { trimmedSong } = await import('./library');
  const R = 48000;
  const src = {
    id: 's1', file: 'a.mp3', title: 'Blues', artist: 'X', album: null, durationMs: 200000, sourceName: 'blues.mp3',
    bytes: 10, mime: 'audio/mpeg', added: 1, bpm: 120, beatFrame: 0.25 * R, loop: { a: 40 * R, b: 50 * R },
  };
  const s = trimmedSong(src, { file: 'corte_1.wav', bytes: 99, durationMs: 60000 }, 30 * R, 90 * R, 5, 'novo');
  assert.equal(s.title, 'Blues (0:30–1:30)');
  assert.equal(s.file, 'corte_1.wav');
  assert.equal(s.sourceName, 'blues.mp3 [0:30–1:30]');
  assert.equal(s.beatFrame, 0.25 * R); // período 0,5 s: 30 s é múltiplo, a batida fica no mesmo lugar
  assert.deepEqual(s.loop, { a: 10 * R, b: 20 * R });
  const s2 = trimmedSong(src, { file: 'c.wav', bytes: 1, durationMs: 1000 }, 45 * R + 0.1 * R, 80 * R, 5, 'n2');
  assert.equal(s2.loop, null); // loop começava antes do corte
  assert.equal(s2.beatFrame, Math.round(0.15 * R));
});
