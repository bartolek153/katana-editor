/**
 * Config plugin do backing track: o app aparece no "Compartilhar" (e no "Abrir com") de arquivos de
 * áudio — e de vídeo, para aproveitar o áudio de um MP4/WebM baixado. O URI chega ao JS por
 * `KatanaPlayer.getPendingShares()` (na abertura e com o app já aberto, evento onShare).
 */
const { withAndroidManifest, AndroidConfig } = require('expo/config-plugins');

const SEND = 'android.intent.action.SEND';
const SEND_MULTIPLE = 'android.intent.action.SEND_MULTIPLE';
const VIEW = 'android.intent.action.VIEW';
const DEFAULT = 'android.intent.category.DEFAULT';

function filter(action, datas) {
  return {
    action: [{ $: { 'android:name': action } }],
    category: [{ $: { 'android:name': DEFAULT } }],
    data: datas.map((d) => ({ $: d })),
  };
}

const FILTERS = [
  filter(SEND, [{ 'android:mimeType': 'audio/*' }, { 'android:mimeType': 'video/*' }]),
  filter(SEND_MULTIPLE, [{ 'android:mimeType': 'audio/*' }, { 'android:mimeType': 'video/*' }]),
  // "Abrir com" de um gerenciador de arquivos: só áudio (não queremos virar player de vídeo)
  filter(VIEW, [{ 'android:scheme': 'content', 'android:mimeType': 'audio/*' }, { 'android:scheme': 'file', 'android:mimeType': 'audio/*' }]),
];

function hasAction(f, action) {
  return (f.action ?? []).some((a) => a.$['android:name'] === action) &&
    (f.data ?? []).some((d) => (d.$['android:mimeType'] ?? '').startsWith('audio/'));
}

module.exports = function withKatanaPlayer(config) {
  return withAndroidManifest(config, (cfg) => {
    const activity = AndroidConfig.Manifest.getMainActivityOrThrow(cfg.modResults);
    activity['intent-filter'] = activity['intent-filter'] ?? [];
    for (const f of FILTERS) {
      const action = f.action[0].$['android:name'];
      if (!activity['intent-filter'].some((x) => hasAction(x, action))) activity['intent-filter'].push(f);
    }
    return cfg;
  });
};
