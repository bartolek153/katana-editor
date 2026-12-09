/** Preferências do app (guardadas no celular, não no amp). Sem React Native, testável. */

/** system = segue a opção do Android ("remover animações"); reduce/full = escolha do usuário. */
export type MotionPref = 'system' | 'reduce' | 'full';

/** Atraso calibrado (tocar junto) de uma saída de áudio. */
export type SyncDelay = { delayMs: number; spreadMs: number; at: number; label: string; mode?: 'captador' | 'tocar' | 'ouvido' };

/** Resolução do vídeo da câmera no Studio (se o celular não tiver, o CameraX usa a maior disponível). */
export type VideoQualityPref = '720p' | '1080p' | '2160p';
export const VIDEO_QUALITIES: VideoQualityPref[] = ['720p', '1080p', '2160p'];

export type Prefs = {
  reduceMotion: MotionPref;
  /** Seletor de pedais mostra o pedal real de referência em vez do nome do Katana. */
  realNames: boolean;
  /** Atraso calibrado por saída de áudio (chave `outputKey` de src/player/usePlayAlong.ts). */
  syncDelays: Record<string, SyncDelay>;
  videoQuality: VideoQualityPref;
  /** Tamanho da prévia da câmera no Studio. */
  videoPreview: 'small' | 'large';
  /** Nuvem (opcional; vazio = desligada): URL da API, domínio do login do Cognito e client id do app. */
  cloud: CloudPrefs;
};

export type CloudPrefs = { apiUrl: string; domain: string; clientId: string };
export const EMPTY_CLOUD: CloudPrefs = { apiUrl: '', domain: '', clientId: '' };

function parseCloud(v: unknown): CloudPrefs {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const str = (x: unknown) => (typeof x === 'string' ? x.trim() : '');
  return { apiUrl: str(o.apiUrl), domain: str(o.domain), clientId: str(o.clientId) };
}

export const DEFAULT_PREFS: Prefs = { reduceMotion: 'system', realNames: false, syncDelays: {}, videoQuality: '720p', videoPreview: 'small', cloud: EMPTY_CLOUD };

function parseSyncDelays(v: unknown): Record<string, SyncDelay> {
  const out: Record<string, SyncDelay> = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [k, d] of Object.entries(v as Record<string, unknown>)) {
    const o = d as Partial<SyncDelay> | null;
    if (o && typeof o.delayMs === 'number' && Number.isFinite(o.delayMs) && o.delayMs > -200 && o.delayMs < 1000) {
      out[k] = {
        delayMs: o.delayMs,
        spreadMs: typeof o.spreadMs === 'number' ? o.spreadMs : 0,
        at: typeof o.at === 'number' ? o.at : 0,
        label: typeof o.label === 'string' ? o.label : k,
        ...(o.mode === 'captador' || o.mode === 'tocar' || o.mode === 'ouvido' ? { mode: o.mode } : {}),
      };
    }
  }
  return out;
}

/** Texto do arquivo -> preferências (campos inválidos ou faltando voltam ao padrão). */
export function parsePrefs(text: string | null | undefined): Prefs {
  let raw: Record<string, unknown> = {};
  try {
    const v = text ? JSON.parse(text) : {};
    if (v && typeof v === 'object' && !Array.isArray(v)) raw = v as Record<string, unknown>;
  } catch {
    // arquivo estragado: fica o padrão
  }
  const rm = raw.reduceMotion;
  return {
    reduceMotion: rm === 'reduce' || rm === 'full' || rm === 'system' ? rm : DEFAULT_PREFS.reduceMotion,
    realNames: typeof raw.realNames === 'boolean' ? raw.realNames : DEFAULT_PREFS.realNames,
    syncDelays: parseSyncDelays(raw.syncDelays),
    videoQuality: VIDEO_QUALITIES.includes(raw.videoQuality as VideoQualityPref)
      ? (raw.videoQuality as VideoQualityPref)
      : DEFAULT_PREFS.videoQuality,
    videoPreview: raw.videoPreview === 'large' ? 'large' : 'small',
    cloud: parseCloud(raw.cloud),
  };
}
