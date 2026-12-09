/**
 * Botão "fone e atraso" (Studio e Looper): ícone de fone + atraso calibrado (ou "calibrar").
 * Largura mínima fixa e `key` no texto: no Android, um Text em negrito que troca de conteúdo às vezes
 * ficava sem desenhar (o botão aparecia vazio no lugar dos ms).
 */
import { Pressable, StyleSheet, Text } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { C } from './theme';

export function CalButton({ delayMs, onPress }: { delayMs: number | null; onPress: () => void }) {
  const text = delayMs != null ? `${Math.round(delayMs)} ms` : 'calibrar';
  const color = delayMs != null ? C.accent : C.warn;
  return (
    <Pressable style={styles.btn} onPress={onPress} accessibilityRole="button" accessibilityLabel={`Fone e atraso: ${text}`}>
      <HeadphonesIcon color={color} />
      <Text key={text} style={[styles.text, { color }]} numberOfLines={1}>
        {text}
      </Text>
    </Pressable>
  );
}

export function HeadphonesIcon({ color, size = 16 }: { color: string; size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <Path d="M3 18v-6a9 9 0 0 1 18 0v6" />
      <Path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z" />
    </Svg>
  );
}

const styles = StyleSheet.create({
  btn: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 32, paddingHorizontal: 10, borderRadius: 8, backgroundColor: C.control },
  text: { minWidth: 58, fontSize: 12, fontWeight: '700', fontVariant: ['tabular-nums'] },
});
