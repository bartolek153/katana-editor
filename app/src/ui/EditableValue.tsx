/** Valor que vira campo de texto ao tocar (Enter ou sair do campo confirma). Usado no knob e no slider. */
import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput } from 'react-native';
import { C } from './theme';

type Props = {
  label: string;
  value: number;
  text: string;
  numeric?: boolean;
  fontSize?: number;
  inputWidth?: number;
  draft: () => string;
  parse: (txt: string) => number | null;
  onChange: (v: number) => void;
};

export function EditableValue({ label, value, text, numeric = true, fontSize = 12, inputWidth = 62, draft, parse, onChange }: Props) {
  const [editing, setEditing] = useState(false);
  const [txt, setTxt] = useState('');
  const commit = () => {
    const v = parse(txt);
    setEditing(false);
    if (v != null && v !== value) onChange(v);
  };
  if (editing) {
    return (
      <TextInput
        autoFocus
        selectTextOnFocus
        value={txt}
        onChangeText={setTxt}
        onSubmitEditing={commit}
        onBlur={commit}
        keyboardType={numeric ? 'numbers-and-punctuation' : 'default'}
        returnKeyType="done"
        style={[styles.input, { width: inputWidth, fontSize: fontSize - 1 }]}
        accessibilityLabel={`Valor de ${label}`}
      />
    );
  }
  return (
    <Pressable
      onPress={() => {
        setTxt(draft());
        setEditing(true);
      }}
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${text}. Toque para digitar`}
      hitSlop={6}
      style={styles.btn}
    >
      <Text style={[styles.value, { fontSize }]} numberOfLines={1}>
        {text}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  btn: { paddingHorizontal: 3, paddingVertical: 2, borderRadius: 6 },
  value: { fontWeight: '600', color: C.text },
  input: {
    height: 26, paddingVertical: 0, paddingHorizontal: 2, borderRadius: 6, borderWidth: 1,
    borderColor: C.accent, backgroundColor: C.bg, color: C.text, fontWeight: '600', textAlign: 'center',
  },
});
