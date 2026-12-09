/**
 * Tomadas na nuvem (React Native): "Enviar para a nuvem" exporta o M4A (mesma exportação AAC do Exportar),
 * junta o `<tomada>_video.mp4` se houver, registra (POST /v1/takes), sobe os arquivos direto no S3 pelas URLs
 * assinadas (UploadTask do expo-file-system, com progresso) e conclui. O que já foi enviado fica em
 * `cloud-takes.json` (marcador ☁ na lista e "Publicar no Instagram").
 */
import { File, Paths, UploadType } from 'expo-file-system';
import { useSyncExternalStore } from 'react';
import type { RecordingFile } from '../../modules/katana-usb';
import { describeError } from './client';
import { cloud } from './session';
import { CloudTakeEntry, CloudTakes, UploadPhase, parseCloudTakes, takeIdOf, uploadPlan, uploadTake } from './takeUpload';

const FILE = 'cloud-takes.json';

export type TakeJob = { phase: UploadPhase; fraction: number } | { phase: 'error'; message: string };

let saved: CloudTakes = load();
let jobs: Record<string, TakeJob> = {};
const listeners = new Set<() => void>();
type Snapshot = { saved: CloudTakes; jobs: Record<string, TakeJob> };
let snap: Snapshot = { saved, jobs };

function emit() {
  snap = { saved, jobs };
  listeners.forEach((l) => l());
}

function file() {
  return new File(Paths.document, FILE);
}

function load(): CloudTakes {
  try {
    const f = file();
    return parseCloudTakes(f.exists ? f.textSync() : null);
  } catch (e) {
    console.log('[nuvem] cloud-takes.json ilegível:', e);
    return { v: 1, takes: {} };
  }
}

function persist() {
  try {
    const f = file();
    if (!f.exists) f.create();
    f.writeSync(JSON.stringify(saved));
  } catch (e) {
    console.log('[nuvem] não consegui salvar cloud-takes.json:', e);
  }
}

function setJob(id: string, j: TakeJob | null) {
  jobs = { ...jobs };
  if (j) jobs[id] = j;
  else delete jobs[id];
  emit();
}

export function useCloudTakes(): Snapshot {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    () => snap,
  );
}

export function cloudEntry(f: RecordingFile): CloudTakeEntry | null {
  return saved.takes[takeIdOf(f.name)] ?? null;
}

export function cloudIdOf(f: RecordingFile): string {
  return takeIdOf(f.name);
}

const uri = (path: string) => (path.startsWith('/') ? 'file://' + path : path);

/** PUT do arquivo inteiro (binário) na URL assinada. */
async function putFile(url: string, path: string, headers: Record<string, string>, contentType: string, onSent: (n: number) => void) {
  const task = new File(uri(path)).createUploadTask(url, {
    httpMethod: 'PUT',
    uploadType: UploadType.BINARY_CONTENT,
    headers,
    mimeType: headers['Content-Type'] ?? contentType,
    onProgress: ({ bytesSent }) => onSent(bytesSent),
  });
  try {
    const r = await task.uploadAsync();
    if (r.status < 200 || r.status >= 300) throw new Error(`o S3 respondeu ${r.status}${r.body ? `: ${r.body.slice(0, 200)}` : ''}`);
  } finally {
    task.release();
  }
}

function sizeOf(path: string): number {
  const f = new File(uri(path));
  if (!f.exists) throw new Error(`arquivo não encontrado: ${path.split('/').pop()}`);
  return f.size ?? 0;
}

export type SendDeps = {
  /** Exporta o áudio da tomada em M4A (o Exportar do Studio) e devolve o caminho. */
  exportM4a: () => Promise<string>;
  /** Conteúdo do `.sync.json` (null = tomada antiga, sem). */
  readSync: () => Promise<unknown | null>;
};

/** Envia (ou tenta de novo). Erros ficam no estado da tomada (vistos na janela Nuvem do Studio). */
export async function sendTake(f: RecordingFile, title: string, deps: SendDeps): Promise<boolean> {
  const id = takeIdOf(f.name);
  const cur = jobs[id];
  if (cur && cur.phase !== 'error') return false; // já enviando
  try {
    setJob(id, { phase: 'export', fraction: 0 });
    const m4a = await deps.exportM4a();
    const sync = await deps.readSync().catch(() => null);
    const video = f.videoPath ? { path: f.videoPath, size: sizeOf(f.videoPath) } : null;
    const plan = uploadPlan({ fileName: f.name, title, sync, m4a: { path: m4a, size: sizeOf(m4a) }, video });
    const r = await uploadTake({ api: cloud, put: putFile }, plan, (phase, fraction) => setJob(id, { phase, fraction }));
    saved = {
      ...saved,
      takes: {
        ...saved.takes,
        [id]: { id, title: plan.input.title, at: Date.now(), hasVideo: !!video, files: plan.input.files.map((x) => x.name) },
      },
    };
    persist();
    setJob(id, null);
    if (r.alreadyThere) console.log(`[nuvem] tomada ${id} já estava na nuvem`);
    return true;
  } catch (e) {
    console.log('[nuvem] envio da tomada falhou:', e);
    setJob(id, { phase: 'error', message: describeError(e) });
    return false;
  }
}

export function clearTakeError(f: RecordingFile) {
  const id = takeIdOf(f.name);
  if (jobs[id]?.phase === 'error') setJob(id, null);
}

/** Tira a marca local (depois de apagar na nuvem, por exemplo). */
export function forgetCloudTake(id: string) {
  if (!saved.takes[id]) return;
  const takes = { ...saved.takes };
  delete takes[id];
  saved = { ...saved, takes };
  persist();
  emit();
}

export const PHASE_LABEL: Record<UploadPhase, string> = {
  export: 'Preparando o M4A…',
  register: 'Registrando na nuvem…',
  upload: 'Enviando',
  complete: 'Conferindo…',
};
