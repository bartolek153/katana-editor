/**
 * Cliente HTTP da API do backend (contrato em backend/api/openapi.yaml). Sem React Native: testável no PC com
 * um fetch falso (client.test.ts).
 *
 * - `Authorization: Bearer <access token>`; o token vem de `token(force)` (src/cloud/auth.ts renova sozinho quando
 *   falta menos de 1 min). Um 401 `token_expired` força a renovação e repete a chamada uma vez.
 * - Erros sempre como `CloudError` com `code`: os do `ErrorBody` do servidor ou os do app (`network`, `timeout`,
 *   `not_configured`, `not_signed_in`, `bad_response`).
 * - Prazo por chamada (padrão 20 s) com AbortController.
 */
import type {
  ApiErrorCode, Me, Post, PostInput, PresetInput, PresetList, RemotePreset, Report, ReportCreated, ReportInput, Take,
  TakeCreated, TakeInput, TakeWithDownloads,
} from './types';

export type ClientErrorCode = ApiErrorCode | 'network' | 'timeout' | 'not_configured' | 'not_signed_in' | 'bad_response';

export class CloudError extends Error {
  readonly status: number;
  readonly code: ClientErrorCode;
  /** 409: estado atual do recurso (`error.current`). */
  readonly current?: unknown;
  constructor(code: ClientErrorCode, message: string, status = 0, current?: unknown) {
    super(message);
    this.name = 'CloudError';
    this.code = code;
    this.status = status;
    this.current = current;
  }
  /** Sem rede / servidor fora / prazo: vale tentar de novo depois (fila offline). */
  get offline(): boolean {
    return this.code === 'network' || this.code === 'timeout' || this.status >= 500;
  }
}

export function isCloudError(e: unknown, code?: ClientErrorCode): e is CloudError {
  return e instanceof CloudError && (code == null || e.code === code);
}

/** Mensagem curta em português para mostrar na tela. */
export function describeError(e: unknown): string {
  if (!(e instanceof CloudError)) return e instanceof Error ? e.message : String(e);
  switch (e.code) {
    case 'network':
      return 'sem conexão com a nuvem';
    case 'timeout':
      return 'a nuvem demorou demais para responder';
    case 'not_configured':
      return 'nuvem não configurada (Configurações → Nuvem)';
    case 'not_signed_in':
    case 'unauthorized':
      return 'entre na nuvem primeiro (Configurações → Nuvem)';
    case 'rate_limited':
      return 'limite diário atingido; tente amanhã';
    case 'upstream':
      return `serviço externo recusou ou está fora do ar (${e.message})`;
    default:
      return e.message || e.code;
  }
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
  status: number;
  ok: boolean;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}>;

export type ClientDeps = {
  /** URL base da API (Function URL), sem a barra do fim. Vazia = não configurada. */
  baseUrl: () => string;
  /** Access token; force = renovar agora (depois de um 401 token_expired). Rejeita com CloudError not_signed_in. */
  token: (force: boolean) => Promise<string>;
  fetch?: FetchLike;
  timeoutMs?: number;
};

export type RequestOptions = {
  body?: unknown;
  headers?: Record<string, string>;
  query?: Record<string, string | number | undefined>;
  /** false = sem Authorization (GET /v1/health). */
  auth?: boolean;
  timeoutMs?: number;
};

export type Response<T> = { status: number; data: T };

export function normalizeBaseUrl(u: string): string {
  let s = u.trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  return s.replace(/\/+$/, '');
}

export class CloudClient {
  private readonly deps: ClientDeps;
  constructor(deps: ClientDeps) {
    this.deps = deps;
  }

  async request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<Response<T>> {
    const base = normalizeBaseUrl(this.deps.baseUrl());
    if (!base) throw new CloudError('not_configured', 'URL da API não configurada');
    const qs = Object.entries(opts.query ?? {})
      .filter(([, v]) => v !== undefined && v !== '')
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
      .join('&');
    const url = base + path + (qs ? `?${qs}` : '');
    const auth = opts.auth !== false;
    let res = await this.once(method, url, opts, auth ? await this.deps.token(false) : null);
    if (auth && res.status === 401 && res.code === 'token_expired') {
      res = await this.once(method, url, opts, await this.deps.token(true));
    }
    if (res.status >= 200 && res.status < 300) return { status: res.status, data: res.json as T };
    const err = (res.json as { error?: { code?: string; message?: string; current?: unknown } } | null)?.error;
    const code = (err?.code as ApiErrorCode | undefined) ?? fallbackCode(res.status);
    throw new CloudError(code, err?.message ?? `HTTP ${res.status}`, res.status, err?.current);
  }

  private async once(method: string, url: string, opts: RequestOptions, token: string | null) {
    const f = this.deps.fetch ?? (globalThis.fetch as unknown as FetchLike);
    const headers: Record<string, string> = { Accept: 'application/json', ...(opts.headers ?? {}) };
    if (token) headers.Authorization = `Bearer ${token}`;
    let body: string | undefined;
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }
    const ctl = new AbortController();
    const ms = opts.timeoutMs ?? this.deps.timeoutMs ?? 20000;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ctl.abort();
    }, ms);
    try {
      const r = await f(url, { method, headers, body, signal: ctl.signal });
      const text = await r.text();
      let json: unknown = null;
      if (text) {
        try {
          json = JSON.parse(text);
        } catch {
          if (r.status >= 200 && r.status < 300) throw new CloudError('bad_response', 'resposta da nuvem não é JSON', r.status);
        }
      }
      const code = (json as { error?: { code?: string } } | null)?.error?.code ?? null;
      return { status: r.status, json, code };
    } catch (e) {
      if (e instanceof CloudError) throw e;
      if (timedOut) throw new CloudError('timeout', `sem resposta em ${Math.round(ms / 1000)} s`);
      throw new CloudError('network', e instanceof Error ? e.message : String(e));
    } finally {
      clearTimeout(timer);
    }
  }

  // ---------------------------------------------------------------- rotas (openapi.yaml)

  me() {
    return this.request<Me>('GET', '/v1/me').then((r) => r.data);
  }

  listPresets(since?: number | null) {
    return this.request<PresetList>('GET', '/v1/presets', { query: { since: since ?? undefined } }).then((r) => r.data);
  }
  /** ifMatch ausente = criar (409 se já existe). */
  putPreset(id: string, input: PresetInput, ifMatch?: number | null) {
    const headers = ifMatch != null ? { 'If-Match': String(ifMatch) } : undefined;
    return this.request<RemotePreset>('PUT', `/v1/presets/${encodeURIComponent(id)}`, { body: input, headers }).then((r) => r.data);
  }
  async deletePreset(id: string, ifMatch: number) {
    await this.request<null>('DELETE', `/v1/presets/${encodeURIComponent(id)}`, { headers: { 'If-Match': String(ifMatch) } });
  }

  createTake(input: TakeInput) {
    return this.request<TakeCreated>('POST', '/v1/takes', { body: input }).then((r) => r.data);
  }
  completeTake(id: string) {
    return this.request<Take>('POST', `/v1/takes/${encodeURIComponent(id)}/complete`, { timeoutMs: 60000 }).then((r) => r.data);
  }
  listTakes() {
    return this.request<{ takes: Take[] }>('GET', '/v1/takes').then((r) => r.data.takes);
  }
  getTake(id: string) {
    return this.request<TakeWithDownloads>('GET', `/v1/takes/${encodeURIComponent(id)}`).then((r) => r.data);
  }
  async deleteTake(id: string) {
    await this.request<null>('DELETE', `/v1/takes/${encodeURIComponent(id)}`);
  }

  previewCaption(takeId: string) {
    return this.request<{ caption: string }>('GET', '/v1/posts/preview-caption', { query: { takeId } }).then((r) => r.data.caption);
  }
  createPost(input: PostInput) {
    return this.request<Post>('POST', '/v1/posts', { body: input }).then((r) => r.data);
  }
  listPosts() {
    return this.request<{ posts: Post[] }>('GET', '/v1/posts').then((r) => r.data.posts);
  }
  cancelPost(id: string) {
    return this.request<Post>('DELETE', `/v1/posts/${encodeURIComponent(id)}`).then((r) => r.data);
  }

  createReport(input: ReportInput) {
    return this.request<ReportCreated>('POST', '/v1/reports', { body: input, timeoutMs: 30000 }).then((r) => r.data);
  }
  submitReport(id: string) {
    return this.request<Report>('POST', `/v1/reports/${encodeURIComponent(id)}/submit`, { timeoutMs: 30000 }).then((r) => r.data);
  }
}

function fallbackCode(status: number): ClientErrorCode {
  if (status === 400) return 'bad_request';
  if (status === 401) return 'unauthorized';
  if (status === 404) return 'not_found';
  if (status === 409) return 'conflict';
  if (status === 413) return 'too_large';
  if (status === 429) return 'rate_limited';
  if (status === 502) return 'upstream';
  return status >= 500 ? 'internal' : 'bad_response';
}
