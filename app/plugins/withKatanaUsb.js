/**
 * Config plugin: quando o Katana é ligado no celular, o Android oferece abrir o app (e, marcando
 * "sempre", já concede a permissão de USB). Gera res/xml/katana_device_filter.xml e o intent-filter.
 */
const fs = require('fs');
const path = require('path');
const { withAndroidManifest, withDangerousMod, AndroidConfig } = require('expo/config-plugins');

// 0582:02F0 em decimal (o Android quer decimal no device_filter)
const FILTER_XML = `<?xml version="1.0" encoding="utf-8"?>
<resources>
  <usb-device vendor-id="1410" product-id="752" />
</resources>
`;

function withFilterXml(config) {
  return withDangerousMod(config, [
    'android',
    async (cfg) => {
      const dir = path.join(cfg.modRequest.platformProjectRoot, 'app', 'src', 'main', 'res', 'xml');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'katana_device_filter.xml'), FILTER_XML);
      return cfg;
    },
  ]);
}

function withManifest(config) {
  return withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults.manifest;
    manifest['uses-feature'] = manifest['uses-feature'] ?? [];
    if (!manifest['uses-feature'].some((f) => f.$['android:name'] === 'android.hardware.usb.host')) {
      manifest['uses-feature'].push({ $: { 'android:name': 'android.hardware.usb.host', 'android:required': 'false' } });
    }
    const activity = AndroidConfig.Manifest.getMainActivityOrThrow(cfg.modResults);
    const ACTION = 'android.hardware.usb.action.USB_DEVICE_ATTACHED';
    activity['intent-filter'] = activity['intent-filter'] ?? [];
    if (!activity['intent-filter'].some((f) => (f.action ?? []).some((a) => a.$['android:name'] === ACTION))) {
      activity['intent-filter'].push({ action: [{ $: { 'android:name': ACTION } }] });
    }
    activity['meta-data'] = activity['meta-data'] ?? [];
    if (!activity['meta-data'].some((m) => m.$['android:name'] === ACTION)) {
      activity['meta-data'].push({ $: { 'android:name': ACTION, 'android:resource': '@xml/katana_device_filter' } });
    }
    return cfg;
  });
}

module.exports = function withKatanaUsb(config) {
  return withManifest(withFilterXml(config));
};
