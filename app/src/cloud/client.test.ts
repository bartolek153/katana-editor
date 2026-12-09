/// <reference types="node" />
/** Cliente da API e sessão do Cognito com fetch falso (sem rede). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CloudClient, CloudError, describeError, normalizeBaseUrl } from './client';
import { Auth, CloudConfig, REFRESH_MARGIN_MS, TokenStore, Tokens, configKey, discovery, jwtPayload } from './auth';

type Call = { url: string; method: string; headers: Record<string, string>; body?: string };
type Reply = { status: number; body?: unknown; raw?: string; delayMs?: number; throws?: Error };

function fakeFetch(replies: (c: Call) => Reply) {
  const calls: Call[] = [];
  const f = async (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => {
    const c = { url, method: init.method, headers: init.headers, body: init.body };
    calls.push(c);
    const r = replies(c);
    if (r.delayMs) {
      await new Promise<void>((res, rej) => {
        const t = setTimeout(res, r.delayMs);
        init.signal?.addEventListener('abort', () => {
          clearTimeout(t);
          rej(new Error('aborted'));
        });
      });
    }
    if (r.throws) throw r.throws;
    const text = r.raw ?? (r.body === undefined ? '' : JSON.stringify(r.body));
    return { status: r.status, ok: r.status < 300, headers: { get: () => null }, text: async () => text };
  };
  return { f, calls };
}

function jwt(payload: Record<string, unknown>): string {
  const b = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b({ alg: 'none' })}.${b(payload)}.x`;
}

const CFG: CloudConfig = { apiUrl: 'api.example.com/', domain: 'https://katana-dev.auth.us-east-1.amazoncognito.com/', clientId: 'cli123' };

class MemStore implements TokenStore {
  t: Tokens | null = null;
  async load() {
    return this.t;
  }
  async save(t: Tokens) {
    this.t = t;
  }
  async clear() {
    this.t = null;
  }
}

test('URLs normalizadas e endpoints do Cognito', () => {
  assert.equal(normalizeBaseUrl(' api.example.com/ '), 'https://api.example.com');
  assert.equal(normalizeBaseUrl(''), '');
  assert.equal(discovery(CFG).tokenEndpoint, 'https://katana-dev.auth.us-east-1.amazoncognito.com/oauth2/token');
  assert.equal(configKey(CFG), 'https://katana-dev.auth.us-east-1.amazoncognito.com|cli123');
});

test('jwtPayload lê o payload (UTF-8) sem conferir assinatura', () => {
  assert.deepEqual(jwtPayload(jwt({ email: 'zé@ex.com', exp: 5 })), { email: 'zé@ex.com', exp: 5 });
  assert.equal(jwtPayload('lixo'), null);
});

test('cliente: Bearer, JSON, query e erro tipado do ErrorBody', async () => {
  const { f, calls } = fakeFetch((c) =>
    c.url.includes('/v1/presets/x')
      ? { status: 409, body: { error: { code: 'conflict', message: 'versão diferente', current: { id: 'x', version: 4 } } } }
      : { status: 200, body: { presets: [], now: 7 } },
  );
  const cli = new CloudClient({ baseUrl: () => 'api.example.com', token: async () => 'tok', fetch: f });
  const r = await cli.listPresets(5);
  assert.equal(r.now, 7);
  assert.equal(calls[0].url, 'https://api.example.com/v1/presets?since=5');
  assert.equal(calls[0].headers.Authorization, 'Bearer tok');
  await assert.rejects(cli.putPreset('x', { name: 'a', tag: 'b', created: 1, dump: {} }, 3), (e: unknown) => {
    assert.ok(e instanceof CloudError);
    assert.equal(e.code, 'conflict');
    assert.equal(e.status, 409);
    assert.deepEqual(e.current, { id: 'x', version: 4 });
    return true;
  });
  assert.equal(calls[1].headers['If-Match'], '3');
  assert.equal(calls[1].headers['Content-Type'], 'application/json');
  assert.equal(JSON.parse(calls[1].body!).name, 'a');
});

test('cliente: 401 token_expired renova e repete uma vez; 401 de novo vira erro', async () => {
  let n = 0;
  const { f, calls } = fakeFetch(() =>
    n++ === 0 ? { status: 401, body: { error: { code: 'token_expired', message: 'x' } } } : { status: 200, body: { sub: 's', username: 'u', clientId: 'c' } },
  );
  const forced: boolean[] = [];
  const cli = new CloudClient({ baseUrl: () => 'h', token: async (force) => (forced.push(force), force ? 'novo' : 'velho'), fetch: f });
  assert.equal((await cli.me()).sub, 's');
  assert.deepEqual(forced, [false, true]);
  assert.equal(calls[1].headers.Authorization, 'Bearer novo');

  const always = fakeFetch(() => ({ status: 401, body: { error: { code: 'token_expired', message: 'x' } } }));
  const cli2 = new CloudClient({ baseUrl: () => 'h', token: async () => 't', fetch: always.f });
  await assert.rejects(cli2.me(), (e: unknown) => e instanceof CloudError && e.code === 'token_expired');
  assert.equal(always.calls.length, 2);
});

test('cliente: sem rede, prazo, sem configuração e resposta estranha', async () => {
  const net = fakeFetch(() => ({ status: 0, throws: new TypeError('Network request failed') }));
  const c1 = new CloudClient({ baseUrl: () => 'h', token: async () => 't', fetch: net.f });
  await assert.rejects(c1.me(), (e: unknown) => e instanceof CloudError && e.code === 'network' && e.offline);

  const slow = fakeFetch(() => ({ status: 200, body: {}, delayMs: 200 }));
  const c2 = new CloudClient({ baseUrl: () => 'h', token: async () => 't', fetch: slow.f, timeoutMs: 20 });
  await assert.rejects(c2.me(), (e: unknown) => e instanceof CloudError && e.code === 'timeout');

  const c3 = new CloudClient({ baseUrl: () => ' ', token: async () => 't', fetch: net.f });
  await assert.rejects(c3.me(), (e: unknown) => e instanceof CloudError && e.code === 'not_configured');

  const html = fakeFetch(() => ({ status: 502, raw: '<html>bad gateway</html>' }));
  const c4 = new CloudClient({ baseUrl: () => 'h', token: async () => 't', fetch: html.f });
  await assert.rejects(c4.me(), (e: unknown) => e instanceof CloudError && e.code === 'upstream' && e.offline);
  assert.match(describeError(new CloudError('rate_limited', 'x', 429)), /limite/);
});

test('cliente: DELETE 204 sem corpo e health sem Authorization', async () => {
  const { f, calls } = fakeFetch((c) => (c.method === 'DELETE' ? { status: 204 } : { status: 200, body: { ok: true } }));
  const cli = new CloudClient({ baseUrl: () => 'h', token: async () => { throw new CloudError('not_signed_in', 'x'); }, fetch: f });
  const r = await cli.request<{ ok: boolean }>('GET', '/v1/health', { auth: false });
  assert.equal(r.data.ok, true);
  assert.equal(calls[0].headers.Authorization, undefined);
  await assert.rejects(cli.deletePreset('a', 1), (e: unknown) => e instanceof CloudError && e.code === 'not_signed_in');
  const ok = new CloudClient({ baseUrl: () => 'h', token: async () => 't', fetch: f });
  await ok.deletePreset('a', 1);
  assert.equal(calls.at(-1)!.headers['If-Match'], '1');
});

test('auth: troca o código (PKCE), guarda e-mail/sub/vencimento', async () => {
  const store = new MemStore();
  const { f, calls } = fakeFetch(() => ({
    status: 200,
    body: { access_token: jwt({ sub: 'u1', exp: 2000 }), id_token: jwt({ email: 'eu@ex.com' }), refresh_token: 'R', expires_in: 3600 },
  }));
  const auth = new Auth({ config: () => CFG, store, fetch: f, now: () => 0 });
  const t = await auth.exchangeCode('CODE', 'VERIF');
  assert.equal(t.email, 'eu@ex.com');
  assert.equal(t.sub, 'u1');
  assert.equal(t.accessExp, 2_000_000);
  assert.equal(store.t?.refreshToken, 'R');
  const body = new URLSearchParams(calls[0].body);
  assert.equal(body.get('grant_type'), 'authorization_code');
  assert.equal(body.get('code_verifier'), 'VERIF');
  assert.equal(body.get('redirect_uri'), 'katana://auth');
  assert.equal(body.get('client_id'), 'cli123');
});

test('auth: renova quando falta < 1 min, uma renovação por vez; refresh recusado = sair', async () => {
  const store = new MemStore();
  let now = 0;
  store.t = { refreshToken: 'R', accessToken: 'A0', accessExp: 10 * 60_000, email: 'e', key: configKey(CFG) };
  let refreshes = 0;
  const { f, calls } = fakeFetch(() => {
    refreshes++;
    return { status: 200, body: { access_token: jwt({ exp: 3600 + now / 1000 }), id_token: jwt({}) }, delayMs: 5 };
  });
  const auth = new Auth({ config: () => CFG, store, fetch: f, now: () => now });
  assert.equal(await auth.accessToken(), 'A0');
  now = 10 * 60_000 - REFRESH_MARGIN_MS + 1;
  const [a, b] = await Promise.all([auth.accessToken(), auth.accessToken()]);
  assert.equal(a, b);
  assert.equal(refreshes, 1);
  assert.equal(new URLSearchParams(calls[0].body).get('grant_type'), 'refresh_token');
  assert.equal(store.t?.refreshToken, 'R', 'Cognito não manda refresh novo: mantém o antigo');
  assert.equal(store.t?.email, 'e');

  const dead = fakeFetch(() => ({ status: 400, body: { error: 'invalid_grant' } }));
  const auth2 = new Auth({ config: () => CFG, store, fetch: dead.f, now: () => now });
  await assert.rejects(auth2.accessToken(true), (e: unknown) => e instanceof CloudError && e.code === 'not_signed_in');
  assert.equal(store.t, null);
});

test('auth: mudar domínio/client id invalida a sessão; sair revoga e apaga mesmo sem rede', async () => {
  const store = new MemStore();
  store.t = { refreshToken: 'R', accessToken: 'A', accessExp: 1e15, key: configKey(CFG) };
  let cfg = CFG;
  const { f, calls } = fakeFetch(() => ({ status: 200, body: {} }));
  const auth = new Auth({ config: () => cfg, store, fetch: f });
  assert.ok(await auth.current());
  cfg = { ...CFG, clientId: 'outro' };
  assert.equal(await auth.current(), null);
  cfg = CFG;
  const r = await auth.signOut();
  assert.equal(r.revoked, true);
  assert.ok(calls[0].url.endsWith('/oauth2/revoke'));
  assert.equal(new URLSearchParams(calls[0].body).get('token'), 'R');
  assert.equal(store.t, null);

  store.t = { refreshToken: 'R', accessToken: 'A', accessExp: 1e15, key: configKey(CFG) };
  const off = fakeFetch(() => ({ status: 0, throws: new Error('offline') }));
  const auth2 = new Auth({ config: () => CFG, store, fetch: off.f });
  assert.equal((await auth2.signOut()).revoked, false);
  assert.equal(store.t, null);
});
