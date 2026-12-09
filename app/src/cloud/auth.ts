/**
 * Sessão do Cognito sem React Native (testável): troca do código do login gerenciado por tokens (PKCE),
 * renovação do access token com o refresh token (10 anos) e revogação. Quem abre o navegador e guarda os
 * tokens no expo-secure-store é session.ts.
 *
 * Endpoints do Cognito (domínio do login gerenciado, ex. katana-dev-123.auth.us-east-1.amazoncognito.com):
 * `/oauth2/authorize`, `/oauth2/token`, `/oauth2/revoke`. App client público (sem secret).
 */
import { CloudError } from './client';

export type CloudConfig = { apiUrl: string; domain: string; clientId: string };

export const REDIRECT_URI = 'katana://auth';
export const SCOPES = ['openid', 'email', 'profile'];
/** Renova o access token quando falta menos que isto para vencer. */
export const REFRESH_MARGIN_MS = 60_000;

export type Tokens = {
  refreshToken: string;
  accessToken: string;
  /** ms epoch em que o access token vence. */
  accessExp: number;
  email?: string;
  sub?: string;
  /** domínio|clientId do login: mudou a configuração = sessão não vale mais. */
  key: string;
};

export interface TokenStore {
  load(): Promise<Tokens | null>;
  save(t: Tokens): Promise<void>;
  clear(): Promise<void>;
}

/** "https://x.auth...com/" ou "x.auth...com" → "https://x.auth...com". */
export function normalizeDomain(d: string): string {
  let s = d.trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  return s.replace(/\/+$/, '');
}

export function configKey(c: CloudConfig): string {
  return `${normalizeDomain(c.domain)}|${c.clientId.trim()}`;
}

export function isConfigured(c: CloudConfig): boolean {
  return !!(c.apiUrl.trim() && c.domain.trim() && c.clientId.trim());
}

export function discovery(c: CloudConfig) {
  const d = normalizeDomain(c.domain);
  return {
    authorizationEndpoint: `${d}/oauth2/authorize`,
    tokenEndpoint: `${d}/oauth2/token`,
    revocationEndpoint: `${d}/oauth2/revoke`,
    endSessionEndpoint: `${d}/logout`,
  };
}

/** Payload de um JWT sem conferir a assinatura (só para mostrar e-mail/sub e ler o exp). */
export function jwtPayload(token: string): Record<string, unknown> | null {
  const part = token.split('.')[1];
  if (!part) return null;
  try {
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((part.length + 3) % 4);
    const bin = atob(b64);
    // UTF-8 sem TextDecoder (nem todo Hermes tem): bytes → %XX → decodeURIComponent
    let pct = '';
    for (let i = 0; i < bin.length; i++) pct += '%' + bin.charCodeAt(i).toString(16).padStart(2, '0');
    return JSON.parse(decodeURIComponent(pct)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{
  status: number;
  text(): Promise<string>;
}>;

type TokenResponse = { access_token?: string; id_token?: string; refresh_token?: string; expires_in?: number; error?: string };

export type AuthDeps = {
  config: () => CloudConfig;
  store: TokenStore;
  fetch?: FetchLike;
  now?: () => number;
  timeoutMs?: number;
};

function form(o: Record<string, string>): string {
  return Object.entries(o)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
}

export class Auth {
  private readonly deps: AuthDeps;
  private refreshing: Promise<Tokens> | null = null;
  private cached: Tokens | null | undefined;

  constructor(deps: AuthDeps) {
    this.deps = deps;
  }

  private now() {
    return (this.deps.now ?? Date.now)();
  }

  /** Tokens guardados que valem para a configuração atual (null = não entrou). */
  async current(): Promise<Tokens | null> {
    if (this.cached === undefined) this.cached = await this.deps.store.load();
    const t = this.cached;
    if (t && t.key !== configKey(this.deps.config())) return null;
    return t;
  }

  /** Access token válido por pelo menos 1 min (renova se precisar; uma renovação por vez). */
  async accessToken(force = false): Promise<string> {
    const t = await this.current();
    if (!t) throw new CloudError('not_signed_in', 'não entrou na nuvem');
    if (!force && t.accessExp - this.now() > REFRESH_MARGIN_MS) return t.accessToken;
    if (!this.refreshing) {
      this.refreshing = this.refresh(t).finally(() => {
        this.refreshing = null;
      });
    }
    return (await this.refreshing).accessToken;
  }

  private async refresh(t: Tokens): Promise<Tokens> {
    const c = this.deps.config();
    const r = await this.post(discovery(c).tokenEndpoint, {
      grant_type: 'refresh_token',
      client_id: c.clientId.trim(),
      refresh_token: t.refreshToken,
    });
    if (r.status === 400 || r.status === 401) {
      // invalid_grant: refresh token revogado ou vencido → precisa entrar de novo
      await this.forget();
      throw new CloudError('not_signed_in', 'a sessão acabou; entre de novo');
    }
    const next = this.fromResponse(r.json, t);
    await this.save(next);
    return next;
  }

  /** Código do login gerenciado (+ code_verifier do PKCE) → tokens guardados. */
  async exchangeCode(code: string, codeVerifier: string, redirectUri = REDIRECT_URI): Promise<Tokens> {
    const c = this.deps.config();
    const r = await this.post(discovery(c).tokenEndpoint, {
      grant_type: 'authorization_code',
      client_id: c.clientId.trim(),
      code,
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
    });
    if (r.status !== 200) {
      throw new CloudError('unauthorized', `o Cognito recusou o código (${r.json?.error ?? r.status})`, r.status);
    }
    if (!r.json?.refresh_token) throw new CloudError('bad_response', 'o Cognito não devolveu o refresh token');
    const t = this.fromResponse(r.json, null);
    await this.save(t);
    return t;
  }

  /** Revoga o refresh token (melhor esforço: sem rede, apaga mesmo assim) e apaga os tokens do aparelho. */
  async signOut(): Promise<{ revoked: boolean }> {
    const t = await this.current();
    let revoked = false;
    if (t) {
      const c = this.deps.config();
      try {
        const r = await this.post(discovery(c).revocationEndpoint, { token: t.refreshToken, client_id: c.clientId.trim() });
        revoked = r.status === 200;
      } catch {
        revoked = false;
      }
    }
    await this.forget();
    return { revoked };
  }

  async forget() {
    this.cached = null;
    await this.deps.store.clear();
  }

  private async save(t: Tokens) {
    this.cached = t;
    await this.deps.store.save(t);
  }

  private fromResponse(j: TokenResponse | null, prev: Tokens | null): Tokens {
    if (!j?.access_token) throw new CloudError('bad_response', 'o Cognito não devolveu o access token');
    const acc = jwtPayload(j.access_token);
    const idp = j.id_token ? jwtPayload(j.id_token) : null;
    const exp = typeof acc?.exp === 'number' ? acc.exp * 1000 : this.now() + (j.expires_in ?? 3600) * 1000;
    const email = typeof idp?.email === 'string' ? idp.email : prev?.email;
    const sub = typeof acc?.sub === 'string' ? acc.sub : typeof idp?.sub === 'string' ? (idp.sub as string) : prev?.sub;
    return {
      refreshToken: j.refresh_token ?? prev?.refreshToken ?? '',
      accessToken: j.access_token,
      accessExp: exp,
      ...(email ? { email } : {}),
      ...(sub ? { sub } : {}),
      key: configKey(this.deps.config()),
    };
  }

  private async post(url: string, body: Record<string, string>): Promise<{ status: number; json: TokenResponse | null }> {
    const f = this.deps.fetch ?? (globalThis.fetch as unknown as FetchLike);
    const ctl = new AbortController();
    const ms = this.deps.timeoutMs ?? 20000;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ctl.abort();
    }, ms);
    try {
      const r = await f(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: form(body),
        signal: ctl.signal,
      });
      const text = await r.text();
      let json: TokenResponse | null = null;
      try {
        json = text ? (JSON.parse(text) as TokenResponse) : null;
      } catch {
        json = null;
      }
      if (r.status >= 500) throw new CloudError('network', `Cognito respondeu ${r.status}`, r.status);
      return { status: r.status, json };
    } catch (e) {
      if (e instanceof CloudError) throw e;
      if (timedOut) throw new CloudError('timeout', 'o Cognito não respondeu');
      throw new CloudError('network', e instanceof Error ? e.message : String(e));
    } finally {
      clearTimeout(timer);
    }
  }
}
