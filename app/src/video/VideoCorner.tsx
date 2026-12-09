/**
 * Vídeo no Studio. A prévia da câmera fica no painel da forma de onda (pequena no canto ou grande ao lado,
 * preferência `videoPreview`); tocar nela (ou no botão Vídeo do transporte) abre a janela do vídeo
 * (VideoSheetBody: ligar/desligar, câmera frontal/traseira, tamanho da prévia). Enquanto a janela está aberta
 * a prévia aparece só nela (um CameraView por vez); gravando, a janela não abre (remontar a câmera perderia o vídeo).
 */
import { CameraView } from 'expo-camera';
import { Pressable, StyleProp, StyleSheet, Text, View, ViewStyle } from 'react-native';
import { usePref, usePrefs } from '../prefs/store';
import { C } from '../ui/theme';
import { TakeVideo } from './useTakeVideo';

function CameraBox({ v, style }: { v: TakeVideo; style: StyleProp<ViewStyle> }) {
  const videoQuality = usePrefs().videoQuality;
  return (
    <View style={[styles.box, style]}>
      <CameraView
        ref={v.cam}
        style={StyleSheet.absoluteFill}
        facing={v.facing}
        mode="video"
        mute={!v.micOk}
        videoQuality={videoQuality}
        onCameraReady={v.onCameraReady}
        onRecordingProgress={v.onRecordingProgress}
      />
      {v.recordingVideo && <View style={styles.recDot} />}
      {!v.ready && <Text style={styles.wait}>câmera…</Text>}
    </View>
  );
}

/** Prévia no painel da forma de onda: `corner` = pequena por cima, no canto; `side` = grande, ao lado das faixas. */
export function VideoPreview({ v, hidden, variant, onPress }: { v: TakeVideo; hidden: boolean; variant: 'corner' | 'side'; onPress: () => void }) {
  if (!v.available || !v.enabled || hidden) return null;
  return (
    <Pressable
      onPress={onPress}
      disabled={v.recordingVideo}
      style={variant === 'corner' ? styles.corner : styles.side}
      accessibilityLabel="Ajustes do vídeo"
    >
      <CameraBox v={v} style={StyleSheet.absoluteFill} />
    </Pressable>
  );
}

export function VideoSheetBody({ v, recording }: { v: TakeVideo; recording: boolean }) {
  const [preview, setPreview] = usePref('videoPreview');
  const quality = usePrefs().videoQuality;
  const lock = recording || v.recordingVideo;
  return (
    <View style={{ gap: 12 }}>
      <Seg items={[['off', 'Só áudio'], ['on', 'Gravar vídeo junto']]} value={v.enabled ? 'on' : 'off'} onPick={(id) => v.setVideo(id === 'on')} disabled={lock} />
      {v.enabled ? (
        <View style={{ flexDirection: 'row', gap: 14 }}>
          <CameraBox v={v} style={{ width: 320, height: 180 }} />
          <View style={{ flex: 1, gap: 10 }}>
            <Text style={styles.label}>Câmera</Text>
            <Seg items={[['front', 'Frontal'], ['back', 'Traseira']]} value={v.facing} onPick={(id) => id !== v.facing && v.flip()} disabled={lock} />
            <Text style={styles.label}>Prévia no Studio</Text>
            <Seg items={[['small', 'Pequena'], ['large', 'Grande']]} value={preview} onPick={(id) => setPreview(id as 'small' | 'large')} />
            <Text style={styles.hint}>
              {v.micOk ? 'Microfone ligado: só serve para alinhar a imagem com o som do amp.' : 'Sem microfone: o vídeo é alinhado só pelo relógio (menos preciso).'}{' '}
              Resolução {quality === '2160p' ? '4K' : quality} (Configurações → Preferências).
            </Text>
          </View>
        </View>
      ) : (
        <Text style={styles.hint}>
          Com vídeo ligado, a câmera grava junto com cada tomada e o app monta o vídeo com o som do amp (e a música, se quiser).
          Depois veja ou exporte em Exportar.
        </Text>
      )}
      {!!v.status && (
        <Text style={styles.status} onPress={() => v.setStatus(null)}>
          {v.status}
        </Text>
      )}
    </View>
  );
}

function Seg({ items, value, onPick, disabled }: { items: [string, string][]; value: string; onPick: (id: string) => void; disabled?: boolean }) {
  return (
    <View style={[styles.seg, disabled && { opacity: 0.4 }]} accessibilityRole="radiogroup">
      {items.map(([id, label]) => (
        <Pressable key={id} onPress={() => onPick(id)} disabled={disabled} style={[styles.segItem, value === id && styles.segOn]} accessibilityRole="radio" accessibilityState={{ checked: value === id }}>
          <Text style={[styles.segText, value === id && { color: '#fff' }]}>{label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderRadius: 8, overflow: 'hidden', backgroundColor: '#000', borderWidth: 1, borderColor: C.border2 },
  corner: { position: 'absolute', right: 8, bottom: 8, width: 128, height: 72 },
  side: { height: '100%', aspectRatio: 16 / 9 },
  recDot: { position: 'absolute', left: 6, top: 6, width: 10, height: 10, borderRadius: 5, backgroundColor: '#F85149' },
  wait: { position: 'absolute', alignSelf: 'center', top: '45%', color: C.faint, fontSize: 11 },
  label: { color: C.muted, fontSize: 12, fontWeight: '700' },
  hint: { color: C.faint, fontSize: 12, lineHeight: 17 },
  status: { color: C.text, fontSize: 13 },
  seg: { flexDirection: 'row', height: 36, borderRadius: 8, overflow: 'hidden', backgroundColor: C.control, alignSelf: 'flex-start' },
  segItem: { paddingHorizontal: 16, justifyContent: 'center' },
  segOn: { backgroundColor: C.accentFill },
  segText: { color: C.text, fontSize: 13, fontWeight: '600' },
});
