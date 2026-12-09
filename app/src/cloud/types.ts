/**
 * Tipos da API do backend, escritos à mão a partir de `backend/api/openapi.yaml` (fonte da verdade; 09/12).
 * Se o contrato mudar, atualizar aqui junto (os nomes seguem os `components/schemas` do openapi).
 */
import type { PatchDump } from '../amp/patch';

/** `ErrorBody.error.code` do openapi. */
export type ApiErrorCode =
  | 'bad_request'
  | 'unauthorized'
  | 'token_expired'
  | 'not_found'
  | 'conflict'
  | 'too_large'
  | 'rate_limited'
  | 'upstream'
  | 'internal';

export type ErrorBody = { error: { code: ApiErrorCode; message: string; current?: unknown } };

export type Presigned = { url: string; method: 'GET' | 'PUT'; headers?: Record<string, string>; expiresAt: string };
export type NamedPresigned = Presigned & { name: string };

export type Health = { ok: boolean; version: string; env: string; time: string };
export type Me = { sub: string; username: string; clientId: string };

// ---------------------------------------------------------------- presets

export type PresetInput = { name: string; tag: string; created: number; from?: string; dump: PatchDump };
export type RemotePreset = PresetInput & { id: string; version: number; updatedAt: number; deleted: boolean };
export type PresetList = { presets: RemotePreset[]; now: number };

// ---------------------------------------------------------------- tomadas

export type TakeFileKind = 'm4a' | 'video' | 'mix' | 'dry' | 'wav';
export type TakeFile = { name: string; kind: TakeFileKind; size: number; contentType: string };
export type TakeInput = { id: string; title: string; syncJson?: Record<string, unknown>; files: TakeFile[] };
export type Take = {
  id: string;
  title: string;
  syncJson?: Record<string, unknown>;
  files: TakeFile[];
  status: 'pending' | 'ready';
  createdAt: number;
};
export type TakeCreated = { take: Take; uploads: NamedPresigned[] };
export type TakeWithDownloads = { take: Take; downloads: NamedPresigned[] };

// ---------------------------------------------------------------- instagram

export type PostStatus = 'scheduled' | 'queued' | 'processing' | 'published' | 'failed' | 'canceled';
export type PostInput = { takeId: string; file?: string; caption?: string; publishAt?: string };
export type Post = {
  id: string;
  takeId: string;
  file?: string;
  caption: string;
  publishAt?: string;
  status: PostStatus;
  igContainerId?: string;
  igMediaId?: string;
  permalink?: string;
  error?: string;
  createdAt: number;
  updatedAt?: number;
};

// ---------------------------------------------------------------- reportes

export type ReportKind = 'bug' | 'idea';
export type ReportInput = {
  kind: ReportKind;
  title: string;
  description?: string;
  app?: { version?: string; build?: string };
  device?: { model?: string; android?: string };
  amp?: { model?: string; firmware?: string };
  log?: string;
  screenshot?: { contentType: 'image/png' | 'image/jpeg'; size: number };
};
export type Report = {
  id: string;
  kind: ReportKind;
  title: string;
  status: 'draft' | 'submitted';
  issueNumber?: number;
  issueUrl?: string;
  hasLog?: boolean;
  hasScreenshot?: boolean;
  createdAt: number;
};
export type ReportCreated = { report: Report; screenshotUpload?: Presigned };

/** Limites do contrato usados no app. */
export const LIMITS = {
  caption: 2200,
  reportTitleMin: 3,
  reportTitle: 120,
  reportDescription: 8000,
  /** `ReportInput.log` (maxLength 204800); o app corta em bytes UTF-8, que nunca passam do nº de caracteres. */
  reportLog: 200 * 1024,
  screenshot: 5 * 1024 * 1024,
  syncJson: 64 * 1024,
  takeTitle: 120,
  presetName: 64,
  presetTag: 32,
  presetFrom: 32,
} as const;
