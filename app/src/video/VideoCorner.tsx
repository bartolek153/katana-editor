/**
 * Canto do painel da forma de onda (Studio): botão "Vídeo / Só áudio" e, com vídeo, a prévia da câmera
 * (frontal por padrão) com o botão de trocar de câmera. Com uma tomada que tem vídeo pronto: "▶ vídeo".
 * Fica por cima do painel (posição absoluta, canto de baixo à direita): não mexe no layout.
 */
import { CameraView } from 'expo-camera';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { RecordingFile } from '../../modules/katana-usb';
import { usePrefs } from '../prefs/store';
import { C } from '../ui/theme';
import { TakeVideo } from './useTakeVideo';

const W = 128;
const H = 72; // 16:9

export function VideoCorner({ v, take, recording }: { v: TakeVideo; take: RecordingFile | null; recording: boolean }) {
  const videoQuality = usePrefs().videoQuality;
  if (!v.available) return null;
  const videoPath = !recording ? take?.videoPath ?? null : null;
  return (
    <View style={styles.corner} pointerEvents="box-none">
      {!!v.status && (
        <Text style={styles.status} numberOfLines={2} onPress={() => v.setStatus(null)}>
          {v.status}
        </Text>
      )}
      <View style={styles.row} pointerEvents="box-none">
        {videoPath && (
          <Pressable onPress={() => v.open(videoPath)} style={styles.pill} accessibilityLabel="Ver o vídeo da tomada">
            <Text style={styles.pillText}>▶ vídeo</Text>
          </Pressable>
        )}
        {v.enabled ? (
          <View style={styles.preview}>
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
            <Pressable
              onPress={v.flip}
              disabled={v.recordingVideo}
              style={[styles.flip, v.recordingVideo && { opacity: 0.3 }]}
              accessibilityLabel="Trocar de câmera"
              hitSlop={6}
            >
              <Text style={styles.flipText}>⟲</Text>
            </Pressable>
            <Pressable
              onPress={() => v.setVideo(false)}
              disabled={v.recordingVideo}
              style={styles.mode}
              accessibilityLabel="Gravar só o áudio"
              hitSlop={6}
            >
              <Text style={styles.modeText}>Vídeo</Text>
            </Pressable>
            {!v.ready && <Text style={styles.wait}>câmera…</Text>}
          </View>
        ) : (
          <Pressable onPress={() => v.setVideo(true)} disabled={recording} style={[styles.pill, recording && { opacity: 0.4 }]} accessibilityLabel="Gravar vídeo junto">
            <Text style={styles.pillText}>Só áudio</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  corner: { position: 'absolute', right: 8, bottom: 8, alignItems: 'flex-end', gap: 4, maxWidth: 300 },
  row: { flexDirection: 'row', alignItems: 'flex-end', gap: 6 },
  status: { color: C.muted, fontSize: 10, backgroundColor: '#000A', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, textAlign: 'right' },
  pill: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 14, backgroundColor: C.control, borderWidth: 1, borderColor: C.border },
  pillText: { color: C.text, fontSize: 11, fontWeight: '600' },
  preview: { width: W, height: H, borderRadius: 8, overflow: 'hidden', backgroundColor: '#000', borderWidth: 1, borderColor: C.border2 },
  recDot: { position: 'absolute', left: 6, top: 6, width: 8, height: 8, borderRadius: 4, backgroundColor: '#F85149' },
  flip: { position: 'absolute', right: 4, top: 2, width: 22, height: 22, alignItems: 'center', justifyContent: 'center', borderRadius: 11, backgroundColor: '#0008' },
  flipText: { color: '#fff', fontSize: 14 },
  mode: { position: 'absolute', left: 4, bottom: 3, paddingHorizontal: 6, paddingVertical: 1, borderRadius: 8, backgroundColor: C.accentFill },
  modeText: { color: '#fff', fontSize: 10, fontWeight: '700' },
  wait: { position: 'absolute', alignSelf: 'center', top: H / 2 - 7, color: C.faint, fontSize: 10 },
});
