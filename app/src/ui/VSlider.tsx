/**
 * Slider vertical (bandas do GE-10): tocar ou arrastar no trilho posiciona; linha do zero no meio;
 * tocar no número para digitar.
 */
import { useRef } from 'react';
import { PanResponder, StyleSheet, Text, View } from 'react-native';
import { EditableValue } from './EditableValue';
import { ValueProps } from './Knob';
import { C } from './theme';

const H = 104;
const THUMB = 10;

export function VSlider({ label, value, min, max, text, numeric = true, draft, parse, onChange }: ValueProps) {
  const live = useRef({ min, max, onChange, value });
  live.current = { min, max, onChange, value };
  const startY = useRef(0);
  const toValue = (y: number) => {
    const { min: lo, max: hi } = live.current;
    const f = 1 - Math.max(0, Math.min(H, y)) / H;
    return Math.round(lo + f * (hi - lo));
  };
  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (e) => {
        startY.current = e.nativeEvent.locationY;
        const v = toValue(startY.current);
        if (v !== live.current.value) live.current.onChange(v);
      },
      onPanResponderMove: (_e, g) => {
        const v = toValue(startY.current + g.dy);
        if (v !== live.current.value) live.current.onChange(v);
      },
      onPanResponderTerminationRequest: () => false,
    }),
  ).current;

  const frac = max > min ? (value - min) / (max - min) : 0;
  const zeroFrac = max > min && min < 0 && max > 0 ? -min / (max - min) : 0;
  const yThumb = (1 - frac) * H;
  const yZero = (1 - zeroFrac) * H;
  const top = Math.min(yThumb, yZero);
  const changed = value !== 0;

  return (
    <View style={styles.wrap}>
      <View style={styles.valueBox}>
        <EditableValue label={label} value={value} text={text} numeric={numeric} fontSize={10} inputWidth={48} draft={draft} parse={parse} onChange={onChange} />
      </View>
      <View style={styles.hit} {...pan.panHandlers} accessibilityRole="adjustable" accessibilityLabel={`${label}: ${text}`}>
        <View style={styles.track} />
        <View style={[styles.zero, { top: yZero }]} />
        <View style={[styles.fill, { top, height: Math.abs(yThumb - yZero) }]} />
        <View style={[styles.thumb, { top: yThumb - THUMB / 2 }]} />
      </View>
      <Text style={[styles.label, changed && { color: C.accent }]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { width: 46, alignItems: 'center', gap: 4 },
  valueBox: { height: 26, justifyContent: 'center' },
  hit: { width: 40, height: H, alignItems: 'center' },
  track: { position: 'absolute', top: 0, bottom: 0, width: 4, borderRadius: 2, backgroundColor: C.track },
  zero: { position: 'absolute', left: 6, right: 6, height: 1, backgroundColor: '#3A3D43' },
  fill: { position: 'absolute', width: 4, borderRadius: 2, backgroundColor: C.accent },
  thumb: { position: 'absolute', width: 22, height: THUMB, borderRadius: 5, backgroundColor: C.text },
  label: { fontSize: 10, fontWeight: '600', color: C.muted },
});
