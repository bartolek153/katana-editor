/** Preferências do app (guardadas no celular, não no amp). Sem React Native, testável. */

/** system = segue a opção do Android ("remover animações"); reduce/full = escolha do usuário. */
export type MotionPref = 'system' | 'reduce' | 'full';

export type Prefs = {
  reduceMotion: MotionPref;
  /** Seletor de pedais mostra o pedal real de referência em vez do nome do Katana. */
  realNames: boolean;
};

export const DEFAULT_PREFS: Prefs = { reduceMotion: 'system', realNames: false };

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
  };
}
