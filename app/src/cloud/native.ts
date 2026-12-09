/**
 * Módulos nativos da nuvem carregados só se existem no APK. Os pacotes expo-secure-store, expo-web-browser,
 * expo-crypto (usado pelo expo-auth-session), expo-application, expo-device e react-native-view-shot entraram em
 * 09/12: num APK antigo (sem recompilar) o `import` normal derrubaria o app inteiro na abertura. Assim, sem eles,
 * só a nuvem fica indisponível ("recompile o app") e o resto continua igual.
 */
import { requireOptionalNativeModule } from 'expo';
import { NativeModules, Platform, TurboModuleRegistry } from 'react-native';
import appJson from '../../app.json';

type SecureStoreMod = typeof import('expo-secure-store');
type AuthSessionMod = typeof import('expo-auth-session');
type WebBrowserMod = typeof import('expo-web-browser');
type ViewShotMod = typeof import('react-native-view-shot');

const has = (name: string) => !!requireOptionalNativeModule(name);

/** Login e tokens dependem destes (o expo-auth-session usa expo-crypto e expo-linking). */
export const cloudNativeAvailable = has('ExpoSecureStore') && has('ExpoWebBrowser') && has('ExpoCrypto') && has('ExpoLinking');

let ss: SecureStoreMod | null | undefined;
export function secureStoreMod(): SecureStoreMod | null {
  if (ss === undefined) ss = cloudNativeAvailable ? (require('expo-secure-store') as SecureStoreMod) : null;
  return ss;
}

let as: AuthSessionMod | null | undefined;
export function authSessionMod(): AuthSessionMod | null {
  if (as === undefined) {
    as = cloudNativeAvailable ? (require('expo-auth-session') as AuthSessionMod) : null;
    if (as) (require('expo-web-browser') as WebBrowserMod).maybeCompleteAuthSession();
  }
  return as;
}

let vs: ViewShotMod | null | undefined;
export function viewShotMod(): ViewShotMod | null {
  if (vs === undefined) {
    const native = TurboModuleRegistry.get('RNViewShot') ?? NativeModules.RNViewShot;
    vs = native ? (require('react-native-view-shot') as ViewShotMod) : null;
  }
  return vs;
}

/** Versão do app: a do APK (expo-application) ou, sem o módulo, a do app.json. */
export function appInfo(): { version: string; build?: string } {
  const m = requireOptionalNativeModule<{ nativeApplicationVersion?: string | null; nativeBuildVersion?: string | null }>('ExpoApplication');
  const version = m?.nativeApplicationVersion || appJson.expo.version;
  const build = m?.nativeBuildVersion || undefined;
  return { version, ...(build ? { build } : {}) };
}

/** Modelo do celular e versão do Android (expo-device; sem ele, só o que o React Native sabe). */
export function deviceInfo(): { model: string; android?: string } {
  const m = requireOptionalNativeModule<{ modelName?: string | null; manufacturer?: string | null; osVersion?: string | null }>('ExpoDevice');
  const api = Platform.OS === 'android' ? `API ${Platform.Version}` : String(Platform.Version);
  const model = [m?.manufacturer, m?.modelName].filter(Boolean).join(' ') || (Platform.constants as { Model?: string }).Model || 'desconhecido';
  const android = m?.osVersion ? `${m.osVersion} (${api})` : api;
  return { model, android };
}
