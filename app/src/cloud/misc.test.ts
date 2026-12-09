/// <reference types="node" />
/** Anel de log, envio de tomada (com API falsa), reporte e agendamento de posts. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CloudError } from './client';
import { LogRing, formatLine, installLogRing, utf8Length } from './logRing';
import { buildReport, defaultsFor, draftProblem, tailBytes } from './report';
import { scheduleDate, scheduleProblem, suggestedSlot, toLocalIso } from './posts';
import { cloudSyncJson, parseCloudTakes, takeIdOf, uploadPlan, uploadTake } from './takeUpload';
import type { TakeInput } from './types';

test('anel de log: guarda só as últimas N, em ordem, e corta pelo tamanho', () => {
  const r = new LogRing(3);
  for (let i = 1; i <= 5; i++) r.push(`l${i}`);
  assert.deepEqual(r.lines(), ['l3', 'l4', 'l5']);
  assert.equal(r.text(), 'l3\nl4\nl5');
  assert.equal(r.text(6), 'l4\nl5', 'cada linha conta +1 byte do \\n');
  assert.equal(utf8Length('ação'), 6);
});

test('anel de log: embrulha o console sem engolir a chamada original', () => {
  const r = new LogRing(10);
  const seen: unknown[][] = [];
  const noop = (..._a: unknown[]) => {};
  const con = { log: (...a: unknown[]) => void seen.push(a), info: noop, warn: noop, error: noop };
  installLogRing(r, con);
  con.log('[presets]', { a: 1 }, new Error('falhou'));
  con.error('x');
  assert.equal(seen.length, 1);
  assert.equal(seen[0][0], '[presets]');
  const ls = r.lines();
  assert.match(ls[0], /^\d\d:\d\d:\d\d\.\d{3} I \[presets\] \{"a":1\} falhou/);
  assert.match(ls[1], / E x$/);
  const circ: Record<string, unknown> = {};
  circ.self = circ;
  assert.match(formatLine('warn', [circ]), / W \[object Object\]$/);
});

test('tomada: id pelo nome do arquivo e syncJson sem BPM cabendo em 64 KB', () => {
  assert.equal(takeIdOf('take_20261207_181500.wav'), 'take_20261207_181500');
  assert.equal(takeIdOf('minha tomada!.wav'), 'minha_tomada');
  const big = {
    version: 2, title: 'x', bpm: 120, song: { id: 's', file: 'f', title: 'Música', bpm: 99 },
    timbre: { name: 'Lead', dump: { a: new Array(5000).fill(1) } },
    log: { ns: new Array(20000).fill(123456789) }, speeds: new Array(100).fill(1), delayMs: 30,
  };
  const out = cloudSyncJson(big);
  assert.equal(out.bpm, undefined);
  assert.equal((out.song as Record<string, unknown>).bpm, undefined);
  assert.equal(out.log, undefined, 'o registro do relógio sai primeiro');
  assert.ok(JSON.stringify(out).length < 64 * 1024);
  assert.equal(big.bpm, 120, 'não mexe no original');
  const small = cloudSyncJson({ version: 2, song: null, log: { ns: [1] } });
  assert.deepEqual(small.log, { ns: [1] }, 'pequeno: vai inteiro');
});

test('tomada: plano com M4A e vídeo, sobe com progresso e conclui', async () => {
  const plan = uploadPlan({
    fileName: 'take_1.wav', title: '  Solo  ', sync: { version: 2, song: null },
    m4a: { path: '/c/a.m4a', size: 300 }, video: { path: '/g/take_1_video.mp4', size: 700 },
  });
  assert.deepEqual(plan.input.files.map((f) => [f.name, f.kind, f.contentType]), [['audio.m4a', 'm4a', 'audio/mp4'], ['video.mp4', 'video', 'video/mp4']]);
  assert.equal(plan.input.title, 'Solo');
  const puts: string[] = [];
  const progress: number[] = [];
  let got: TakeInput | null = null;
  const r = await uploadTake(
    {
      api: {
        createTake: async (input) => {
          got = input;
          return {
            take: { id: input.id, title: input.title, files: input.files, status: 'pending', createdAt: 1 },
            uploads: input.files.map((f) => ({ name: f.name, url: `https://s3/${f.name}`, method: 'PUT' as const, headers: { 'Content-Type': f.contentType }, expiresAt: '' })),
          };
        },
        completeTake: async (id) => ({ id, title: 't', files: [], status: 'ready', createdAt: 1 }),
      },
      put: async (url, path, headers, _ct, onSent) => {
        puts.push(`${url} ${path} ${headers['Content-Type']}`);
        onSent(100);
      },
    },
    plan,
    (_ph, f) => progress.push(f),
  );
  assert.equal(r.take?.status, 'ready');
  assert.equal(got!.id, 'take_1');
  assert.deepEqual(puts, ['https://s3/audio.m4a /c/a.m4a audio/mp4', 'https://s3/video.mp4 /g/take_1_video.mp4 video/mp4']);
  assert.ok(progress.includes(0.1) && progress.includes(0.3) && progress.includes(0.4) && progress.at(-1) === 1);
});

test('tomada: já pronta na nuvem (409) não é erro; falha no PUT propaga', async () => {
  const plan = uploadPlan({ fileName: 't.wav', title: '', sync: null, m4a: { path: '/a', size: 1 }, video: null });
  assert.equal(plan.input.syncJson, undefined);
  const r = await uploadTake(
    { api: { createTake: async () => { throw new CloudError('conflict', 'já existe', 409); }, completeTake: async () => { throw new Error('não'); } }, put: async () => {} },
    plan,
  );
  assert.deepEqual(r, { take: null, alreadyThere: true });
  await assert.rejects(
    uploadTake(
      {
        api: {
          createTake: async (i) => ({ take: { id: i.id, title: '', files: [], status: 'pending', createdAt: 0 }, uploads: [{ name: 'audio.m4a', url: 'u', method: 'PUT', expiresAt: '' }] }),
          completeTake: async () => { throw new Error('não deveria'); },
        },
        put: async () => { throw new Error('S3 respondeu 403'); },
      },
      plan,
    ),
    /403/,
  );
  assert.throws(() => uploadPlan({ fileName: 't.wav', title: '', sync: null, m4a: null, video: null }), /nada/);
  assert.deepEqual(parseCloudTakes('lixo'), { v: 1, takes: {} });
  assert.equal(parseCloudTakes(JSON.stringify({ takes: { a: { id: 'a', at: 1, hasVideo: 1 } } })).takes.a.hasVideo, true);
});

test('reporte: bug anexa contexto, log cortado pelo fim; ideia sem anexos por padrão', () => {
  assert.match(draftProblem({ kind: 'bug', title: 'ab', description: '', attachLog: true, attachScreenshot: true })!, /3 letras/);
  const ctx = {
    app: { version: '1.0.0', build: '7' }, device: { model: 'Moto', android: '14 (API 34)' }, amp: { model: 'KATANA-50', firmware: '05 00 00 00' },
    log: 'velho\n' + 'x'.repeat(10) + '\nnovo', screenshot: { contentType: 'image/jpeg' as const, size: 1000 },
  };
  const bug = buildReport({ kind: 'bug', title: ' Trava ', description: ' desc ', ...defaultsFor('bug') }, ctx);
  assert.deepEqual(bug.app, { version: '1.0.0', build: '7' });
  assert.equal(bug.title, 'Trava');
  assert.equal(bug.description, 'desc');
  assert.equal(bug.amp?.model, 'KATANA-50');
  assert.ok(bug.log?.endsWith('novo'));
  assert.deepEqual(bug.screenshot, { contentType: 'image/jpeg', size: 1000 });
  const idea = buildReport({ kind: 'idea', title: 'Ideia boa', description: '', ...defaultsFor('idea') }, ctx);
  assert.equal(idea.log, undefined);
  assert.equal(idea.screenshot, undefined);
  assert.equal(tailBytes('aaaéé', 4), 'éé');
  assert.equal(tailBytes('a😀', 4), '😀');
  assert.equal(tailBytes('a😀', 3), '');
});

test('agendamento: ISO com o fuso do aparelho, limites e sugestão', () => {
  const d = new Date(2026, 11, 9, 20, 30, 0);
  const iso = toLocalIso(d);
  assert.match(iso, /^2026-12-09T20:30:00[+-]\d\d:\d\d$/);
  assert.equal(new Date(iso).getTime(), d.getTime());
  const now = new Date(2026, 11, 9, 10, 0, 0);
  assert.equal(scheduleProblem(new Date(now.getTime() + 30_000), now)?.includes('1 minuto'), true);
  assert.equal(scheduleProblem(new Date(now.getTime() + 76 * 86400_000), now)?.includes('75 dias'), true);
  assert.equal(scheduleProblem(scheduleDate(now, 1, 9, 0), now), null);
  assert.deepEqual(suggestedSlot(new Date(2026, 11, 9, 23, 20)), { dayOffset: 1, hour: 0, minute: 30 });
  assert.deepEqual(suggestedSlot(new Date(2026, 11, 9, 10, 0)), { dayOffset: 0, hour: 11, minute: 0 });
});
