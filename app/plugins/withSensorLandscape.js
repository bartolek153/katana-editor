/**
 * Paisagem nos dois sentidos: o "orientation": "landscape" do Expo fixa um lado só (screenOrientation="landscape");
 * sensorLandscape deixa girar 180° (câmera do celular de um lado ou do outro).
 */
const { withAndroidManifest } = require('expo/config-plugins');

module.exports = function withSensorLandscape(config) {
  return withAndroidManifest(config, (cfg) => {
    const app = cfg.modResults.manifest.application?.[0];
    for (const act of app?.activity ?? []) {
      if (act.$['android:name'] === '.MainActivity') act.$['android:screenOrientation'] = 'sensorLandscape';
    }
    return cfg;
  });
};
