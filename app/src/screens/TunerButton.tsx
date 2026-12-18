/**
 * Botão do afinador na barra de cima (pedalboard): abre o afinador numa janela. Enquanto ela está aberta a
 * captura USB fica ligada (useRecorder); sem o amp o afinador mostra leituras simuladas.
 */
import { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { useRecorder } from '../audio/useRecorder';
import { CaptureWarning } from '../ui/CaptureWarning';
import { C } from '../ui/theme';
import { TunerTab } from './TunerTab';

export function TunerButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pressable onPress={() => setOpen(true)} style={styles.btn} hitSlop={4} accessibilityLabel="Afinador">
        <TunerIcon />
      </Pressable>
      {open && (
        <Modal transparent visible animationType="fade" onRequestClose={() => setOpen(false)} supportedOrientations={['landscape', 'landscape-left', 'landscape-right']} statusBarTranslucent navigationBarTranslucent>
          <TunerSheet onClose={() => setOpen(false)} />
        </Modal>
      )}
    </>
  );
}

function TunerSheet({ onClose }: { onClose: () => void }) {
  const r = useRecorder();
  return (
    <View style={styles.bg}>
      <View style={styles.sheet}>
        <View style={styles.head}>
          <Text style={styles.title}>Afinador</Text>
          <Pressable onPress={onClose} style={styles.close} accessibilityRole="button">
            <Text style={styles.closeText}>Fechar</Text>
          </Pressable>
        </View>
        <CaptureWarning r={r} />
        <View style={{ height: 300 }}>
          <TunerTab capturing={r.capturing} />
        </View>
      </View>
    </View>
  );
}

/** Diapasão. */
function TunerIcon() {
  return (
    <Svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke={C.text} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <Path d="M8 2v7a4 4 0 0 0 8 0V2" />
      <Path d="M12 13v9" />
    </Svg>
  );
}

const styles = StyleSheet.create({
  btn: { width: 36, height: 44, alignItems: 'center', justifyContent: 'center' },
  bg: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'center' },
  sheet: { width: 720, maxWidth: '94%', maxHeight: '94%', backgroundColor: C.panel, borderRadius: 14, padding: 14, gap: 10, borderWidth: 1, borderColor: C.line },
  head: { flexDirection: 'row', alignItems: 'center' },
  title: { flex: 1, color: C.text, fontSize: 17, fontWeight: '700' },
  close: { height: 30, paddingHorizontal: 10, borderRadius: 8, justifyContent: 'center', backgroundColor: C.control },
  closeText: { color: C.text, fontSize: 12, fontWeight: '600' },
});
