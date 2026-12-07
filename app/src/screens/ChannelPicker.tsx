/**
 * Gravar num canal: escolher o canal (diálogo) e confirmar (Alert). Usado pelo Salvar do topo
 * (quando o som atual é o PANEL) e pelo "Gravar em canal" da aba Presets.
 */
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import Reanimated from 'react-native-reanimated';
import { PATCH_WRITE_ENABLED, WRITABLE_PATCHES, channelLabel } from '../protocol/katana';
import { fadeIn } from '../ui/motion';
import { C } from '../ui/theme';

/** Pergunta antes de sobrescrever o canal. Resolve true se o usuário confirmou. */
export function confirmWrite(patch: number, storedName: string | undefined, what: string): Promise<boolean> {
  if (!PATCH_WRITE_ENABLED) {
    Alert.alert('Gravar no canal está desligado', 'O PATCH_WRITE foi desligado no app (PATCH_WRITE_ENABLED).');
    return Promise.resolve(false);
  }
  const label = channelLabel(patch);
  const old = storedName?.trim() ? ` (“${storedName.trim()}”)` : '';
  return new Promise((resolve) =>
    Alert.alert(
      `Gravar no canal ${label}?`,
      `${what} vai para ${label}. Isso substitui o que está gravado lá${old}.`,
      [
        { text: 'Cancelar', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Gravar', style: 'destructive', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    ),
  );
}

export function ChannelPicker({
  title,
  subtitle,
  names,
  current,
  onPick,
  onClose,
}: {
  title: string;
  subtitle?: string;
  names: Record<number, string>;
  current?: number;
  onPick: (patch: number) => void;
  onClose: () => void;
}) {
  return (
    <Reanimated.View entering={fadeIn} style={styles.backdrop}>
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Fechar" />
      <View style={styles.dlg}>
        <Text style={styles.title}>{title}</Text>
        {subtitle && <Text style={styles.sub}>{subtitle}</Text>}
        <View style={styles.grid}>
          {WRITABLE_PATCHES.map((patch) => (
            <Pressable
              key={patch}
              onPress={() => onPick(patch)}
              style={[styles.item, patch === current && { borderColor: C.accent }]}
              accessibilityLabel={`Gravar em ${channelLabel(patch)}`}
            >
              <Text style={styles.label}>{channelLabel(patch)}</Text>
              <Text style={styles.name} numberOfLines={1}>{names[patch]?.trim() || '…'}</Text>
            </Pressable>
          ))}
        </View>
        <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
          <Pressable onPress={onClose} style={styles.btn}>
            <Text style={styles.btnText}>Cancelar</Text>
          </Pressable>
        </View>
      </View>
    </Reanimated.View>
  );
}

const styles = StyleSheet.create({
  backdrop: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'center', zIndex: 20 },
  dlg: { width: 460, padding: 18, borderRadius: 14, backgroundColor: C.panel, borderWidth: 1, borderColor: C.border, gap: 12 },
  title: { fontSize: 18, fontWeight: '700', color: C.text },
  sub: { fontSize: 12, color: C.muted },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  item: { width: 205, height: 56, paddingHorizontal: 12, borderRadius: 10, backgroundColor: C.control, borderWidth: 2, borderColor: 'transparent', justifyContent: 'center', gap: 2 },
  label: { fontSize: 12, fontWeight: '600', color: C.accent },
  name: { fontSize: 15, fontWeight: '700', color: C.text },
  btn: { height: 44, paddingHorizontal: 14, borderRadius: 10, borderWidth: 1, borderColor: C.border2, justifyContent: 'center' },
  btnText: { fontSize: 14, fontWeight: '700', color: C.text },
});
