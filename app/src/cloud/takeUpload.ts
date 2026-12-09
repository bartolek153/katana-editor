/**
 * Enviar uma tomada para a nuvem, sem React Native (testável, takeUpload.test.ts). Sequência do contrato:
 * POST /v1/takes {id, title, syncJson, files} → PUT de cada arquivo na URL assinada → POST /v1/takes/{id}/complete.
 * Quem exporta o M4A e faz o PUT de verdade (expo-file-system) é cloudTakes.ts.
 *
 * O `syncJson` é o `.sync.json` da tomada **sem BPM** (decisão do usuário) e cabendo em 64 KB: se passar, sai
 * primeiro o registro do relógio (`log`, só serve para refazer o mix no celular), depois as velocidades e, por
 * último, o patch do timbre (fica o nome).
 */
import { CloudError } from './client';
import { utf8Length } from './logRing';
import { LIMITS, Take, TakeCreated, TakeFile, TakeInput } from './types';

/** "take_20261207_181500.wav" → "take_20261207_181500" (o padrão de id do contrato: A-Z a-z 0-9 _ -, até 64). */
export function takeIdOf(fileName: string): string {
  const base = fileName.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  return (base || 'tomada').slice(0, 64);
}


function stripBpm(o: Record<string, unknown>) {
  delete o.bpm;
  delete o.tempo;
  const song = o.song as Record<string, unknown> | null | undefined;
  if (song && typeof song === 'object') {
    delete song.bpm;
    delete song.beatMs;
    delete song.tempo;
  }
}

/** `.sync.json` → o que vai no POST (cópia; o arquivo local não muda). */
export function cloudSyncJson(sync: unknown, maxBytes: number = LIMITS.syncJson - 1024): Record<string, unknown> {
  const o = JSON.parse(JSON.stringify(sync ?? {})) as Record<string, unknown>;
  stripBpm(o);
  const fits = () => utf8Length(JSON.stringify(o)) <= maxBytes;
  if (fits()) return o;
  delete o.log;
  if (fits()) return o;
  delete o.speeds;
  if (fits()) return o;
  const t = o.timbre as { name?: string } | null | undefined;
  if (t && typeof t === 'object') o.timbre = { name: t.name ?? '' };
  if (fits()) return o;
  // ainda grande (não deveria): só o essencial
  const keep = ['version', 'title', 'startedAt', 'song', 'timbre', 'delayMs', 'nudgeMs', 'pitch', 'frames'];
  for (const k of Object.keys(o)) if (!keep.includes(k)) delete o[k];
  return o;
}

export type UploadItem = TakeFile & { path: string };

export type UploadPlanInput = {
  /** Nome do WAV da tomada (dá o id). */
  fileName: string;
  title: string;
  sync: unknown | null;
  /** M4A exportado (mix com a música ou só a guitarra). */
  m4a: { path: string; size: number } | null;
  /** `<tomada>_video.mp4`, se houver. */
  video: { path: string; size: number } | null;
};

export function uploadPlan(i: UploadPlanInput): { input: TakeInput; items: UploadItem[] } {
  const items: UploadItem[] = [];
  if (i.m4a) items.push({ name: 'audio.m4a', kind: 'm4a', size: i.m4a.size, contentType: 'audio/mp4', path: i.m4a.path });
  if (i.video) items.push({ name: 'video.mp4', kind: 'video', size: i.video.size, contentType: 'video/mp4', path: i.video.path });
  if (!items.length) throw new Error('nada para enviar');
  for (const it of items) if (!(it.size > 0)) throw new Error(`${it.name} está vazio`);
  const id = takeIdOf(i.fileName);
  const title = (i.title.trim() || id).slice(0, LIMITS.takeTitle);
  return {
    input: {
      id,
      title,
      ...(i.sync ? { syncJson: cloudSyncJson(i.sync) } : {}),
      files: items.map(({ name, kind, size, contentType }) => ({ name, kind, size, contentType })),
    },
    items,
  };
}

export type UploadPhase = 'export' | 'register' | 'upload' | 'complete';

export type UploadDeps = {
  api: { createTake(input: TakeInput): Promise<TakeCreated>; completeTake(id: string): Promise<Take> };
  /** PUT do arquivo inteiro na URL assinada com os headers dados; `sent` = bytes já enviados. Rejeita se não for 2xx. */
  put(url: string, path: string, headers: Record<string, string>, contentType: string, onSent: (sent: number) => void): Promise<void>;
};

export type UploadOutcome = { take: Take | null; alreadyThere: boolean };

/**
 * Registra, sobe os arquivos e conclui. Id já pronto na nuvem (409 no POST) = já estava lá (não é erro).
 * Progresso: fração 0–1 dos bytes.
 */
export async function uploadTake(
  deps: UploadDeps,
  plan: { input: TakeInput; items: UploadItem[] },
  onProgress: (phase: UploadPhase, fraction: number) => void = () => {},
): Promise<UploadOutcome> {
  onProgress('register', 0);
  let created: TakeCreated;
  try {
    created = await deps.api.createTake(plan.input);
  } catch (e) {
    if (e instanceof CloudError && e.code === 'conflict') return { take: null, alreadyThere: true };
    throw e;
  }
  const total = plan.items.reduce((n, it) => n + it.size, 0);
  let done = 0;
  for (const it of plan.items) {
    const up = created.uploads.find((u) => u.name === it.name);
    if (!up) throw new Error(`a nuvem não mandou a URL de ${it.name}`);
    const base = done;
    await deps.put(up.url, it.path, up.headers ?? { 'Content-Type': it.contentType }, it.contentType, (sent) =>
      onProgress('upload', total ? Math.min(1, (base + sent) / total) : 1),
    );
    done += it.size;
    onProgress('upload', total ? done / total : 1);
  }
  onProgress('complete', 1);
  const take = await deps.api.completeTake(plan.input.id);
  return { take, alreadyThere: false };
}

// ---------------------------------------------------------------- estado local (cloud-takes.json)

export type CloudTakeEntry = { id: string; title: string; at: number; hasVideo: boolean; files: string[] };
export type CloudTakes = { v: 1; takes: Record<string, CloudTakeEntry> };

export function parseCloudTakes(text: string | null | undefined): CloudTakes {
  try {
    const o = text ? (JSON.parse(text) as Partial<CloudTakes>) : null;
    const out: CloudTakes = { v: 1, takes: {} };
    for (const [k, e] of Object.entries(o?.takes ?? {})) {
      if (e && typeof e.id === 'string' && typeof e.at === 'number') {
        out.takes[k] = {
          id: e.id,
          title: typeof e.title === 'string' ? e.title : e.id,
          at: e.at,
          hasVideo: !!e.hasVideo,
          files: Array.isArray(e.files) ? e.files.filter((f): f is string => typeof f === 'string') : [],
        };
      }
    }
    return out;
  } catch {
    return { v: 1, takes: {} };
  }
}
