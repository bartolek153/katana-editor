/** Janela de renomear (músicas, tomadas, sessões do looper). O Alert.prompt só existe no iOS. `initial` null = fechada. */
import { useEffect, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { C } from './theme';

export function RenameDialog({ heading, initial, allowEmpty, emptyHint, onClose, onSave }: {
  heading: string; initial: string | null; allowEmpty?: boolean; emptyHint?: string; onClose: () => void; onSave: (title: string) => void;
}) {
  const [text, setText] = useState('');
  useEffect(() => setText(initial ?? ''), [initial]);
  const ok = allowEmpty || !!text.trim();
  const save = () => ok && onSave(text.trim());
  return (
    <Modal transparent visible={initial != null} animationType="fade" onRequestClose={onClose} supportedOrientations={['landscape', 'portrait']}>
      <View style={styles.bg}>
        <View style={styles.sheet}>
          <Text style={styles.title}>{heading}</Text>
          <TextInput
            value={text}
            onChangeText={setText}
            autoFocus
            selectTextOnFocus
            maxLength={80}
            onSubmitEditing={save}
            style={styles.input}
            placeholder={allowEmpty ? emptyHint ?? 'Nome (vazio = padrão)' : 'Nome'}
            placeholderTextColor={C.faint}
          />
          <View style={styles.row}>
            <Pressable onPress={onClose} style={styles.btn} accessibilityRole="button">
              <Text style={styles.btnText}>Cancelar</Text>
            </Pressable>
            <Pressable onPress={save} disabled={!ok} style={[styles.btn, styles.btnOn, !ok && { opacity: 0.4 }]} accessibilityRole="button">
              <Text style={[styles.btnText, { color: '#fff' }]}>Salvar</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  bg: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'flex-start', paddingTop: 24 },
  sheet: { width: 440, maxWidth: '94%', backgroundColor: C.panel, borderRadius: 14, padding: 14, gap: 12, borderWidth: 1, borderColor: C.line },
  title: { color: C.text, fontSize: 17, fontWeight: '700' },
  input: { height: 44, borderRadius: 8, paddingHorizontal: 12, backgroundColor: C.card, color: C.text, fontSize: 15, borderWidth: 1, borderColor: C.border2 },
  row: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  btn: { height: 34, paddingHorizontal: 14, borderRadius: 8, justifyContent: 'center', backgroundColor: C.control },
  btnOn: { backgroundColor: C.accentFill },
  btnText: { color: C.text, fontSize: 13, fontWeight: '600' },
});
