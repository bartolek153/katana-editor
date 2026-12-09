/**
 * Conta na nuvem (React Native): configuração (prefs.cloud), login gerenciado do Cognito no navegador
 * (expo-auth-session + expo-web-browser, code + PKCE S256, redirect `katana://auth`), tokens no expo-secure-store
 * e o cliente da API pronto para usar (`cloud`). Tudo opcional: sem configuração o app segue 100 % local.
 *
 * O login gerenciado cuida do código por e-mail e da passkey; acontece uma vez por aparelho (refresh token de
 * 10 anos). O access token (1 h) é renovado sozinho por auth.ts.
 */
import { useSyncExternalStore } from 'react';
import { getPrefs } from '../prefs/store';
import { Auth, REDIRECT_URI, SCOPES, TokenStore, Tokens, discovery, isConfigured } from './auth';
import { CloudClient, CloudError, describeError } from './client';
import { authSessionMod, cloudNativeAvailable, secureStoreMod } from './native';

const K_REFRESH = 'katana_cloud_refresh';
const K_ACCESS = 'katana_cloud_access';

/** Refresh token numa chave e o resto (access token, vencimento, e-mail) noutra: cada valor fica < 2 KB. */
const secureStore: TokenStore = {
  async load() {
    const SecureStore = secureStoreMod();
    if (!SecureStore) return null;
    try {
      const refresh = await SecureStore.getItemAsync(K_REFRESH);
      const rest = await SecureStore.getItemAsync(K_ACCESS);
      if (!refresh || !rest) return null;
      const o = JSON.parse(rest) as Omit<Tokens, 'refreshToken'>;
      return { ...o, refreshToken: refresh };
    } catch (e) {
      console.log('[nuvem] não consegui ler os tokens:', e);
      return null;
    }
  },
  async save(t) {
    const SecureStore = secureStoreMod();
    if (!SecureStore) throw new CloudError('not_configured', 'este APK não tem o módulo de login; recompile o app');
    const { refreshToken, ...rest } = t;
    await SecureStore.setItemAsync(K_REFRESH, refreshToken);
    await SecureStore.setItemAsync(K_ACCESS, JSON.stringify(rest));
  },
  async clear() {
    const SecureStore = secureStoreMod();
    if (!SecureStore) return;
    await SecureStore.deleteItemAsync(K_REFRESH).catch(() => {});
    await SecureStore.deleteItemAsync(K_ACCESS).catch(() => {});
  },
};

export const cloudConfig = () => getPrefs().cloud;
export const auth = new Auth({ config: cloudConfig, store: secureStore });
export const cloud = new CloudClient({ baseUrl: () => cloudConfig().apiUrl, token: (force) => auth.accessToken(force) });

export type CloudStatus =
  | { phase: 'unavailable' } // APK sem os módulos nativos (recompilar)
  | { phase: 'off' } // sem configuração
  | { phase: 'signedOut'; message?: string }
  | { phase: 'signingIn' }
  | { phase: 'signedIn'; email?: string; sub?: string; username?: string }
  | { phase: 'error'; message: string };

let status: CloudStatus = !cloudNativeAvailable ? { phase: 'unavailable' } : !isConfigured(cloudConfig()) ? { phase: 'off' } : { phase: 'signedOut' };
let checked = false;
const listeners = new Set<() => void>();

function setStatus(s: CloudStatus) {
  status = s;
  listeners.forEach((l) => l());
}

export function cloudStatus(): CloudStatus {
  if (!checked) {
    checked = true;
    // fora do render (o getSnapshot do useSyncExternalStore não pode avisar os ouvintes na hora)
    setTimeout(() => refreshStatus().catch(() => {}), 0);
  }
  return status;
}

export function useCloudStatus(): CloudStatus {
  return useSyncExternalStore((l) => {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, cloudStatus);
}

/** Relê a situação (depois de mudar a configuração, por exemplo). */
export async function refreshStatus(): Promise<CloudStatus> {
  if (!cloudNativeAvailable) {
    setStatus({ phase: 'unavailable' });
    return status;
  }
  if (!isConfigured(cloudConfig())) {
    setStatus({ phase: 'off' });
    return status;
  }
  const t = await auth.current();
  setStatus(t ? { phase: 'signedIn', email: t.email, sub: t.sub } : { phase: 'signedOut' });
  return status;
}

/** Conectado e com configuração: dá para chamar a API. */
export function canUseCloud(): boolean {
  return cloudStatus().phase === 'signedIn';
}

/** Abre o login gerenciado do Cognito no navegador. */
export async function signIn(): Promise<CloudStatus> {
  const cfg = cloudConfig();
  const AuthSession = authSessionMod();
  if (!AuthSession) {
    setStatus({ phase: 'unavailable' });
    return status;
  }
  if (!isConfigured(cfg)) {
    setStatus({ phase: 'off' });
    return status;
  }
  setStatus({ phase: 'signingIn' });
  try {
    const request = new AuthSession.AuthRequest({
      clientId: cfg.clientId.trim(),
      redirectUri: REDIRECT_URI,
      scopes: SCOPES,
      responseType: AuthSession.ResponseType.Code,
      usePKCE: true,
      codeChallengeMethod: AuthSession.CodeChallengeMethod.S256,
    });
    const res = await request.promptAsync(discovery(cfg));
    if (res.type !== 'success') {
      const msg = res.type === 'error' ? res.error?.message ?? res.params?.error_description ?? 'o login falhou' : undefined;
      setStatus(msg ? { phase: 'error', message: msg } : { phase: 'signedOut', message: 'Login cancelado.' });
      return status;
    }
    const code = res.params.code;
    if (!code || !request.codeVerifier) throw new Error('o Cognito não devolveu o código');
    const t = await auth.exchangeCode(code, request.codeVerifier, REDIRECT_URI);
    setStatus({ phase: 'signedIn', email: t.email, sub: t.sub });
    // confere a API e pega o nome de usuário (sem rede ou API fora: continua conectado)
    cloud
      .me()
      .then((me) => status.phase === 'signedIn' && setStatus({ ...status, username: me.username, sub: me.sub }))
      .catch((e) => console.log('[nuvem] /v1/me falhou:', describeError(e)));
  } catch (e) {
    console.log('[nuvem] login falhou:', e);
    setStatus({ phase: 'error', message: describeError(e) });
  }
  return status;
}

/** "Sair deste aparelho": revoga o refresh token no Cognito e apaga os tokens. */
export async function signOut(): Promise<{ revoked: boolean }> {
  const r = await auth.signOut();
  await refreshStatus();
  return r;
}

/** GET /v1/me (botão "Testar conexão"). */
export async function checkConnection(): Promise<string> {
  const me = await cloud.me();
  if (status.phase === 'signedIn') setStatus({ ...status, username: me.username, sub: me.sub });
  return me.username || me.sub;
}
