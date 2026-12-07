/**
 * Slider horizontal simples (posição da música, velocidade, volume): tocar ou arrastar no trilho.
 * `onChange` durante o arraste, `onCommit` ao soltar (para quem só quer o valor final, ex. seek).
 * `marks` desenha faixas sobre o trilho (ex. o trecho A–B do loop).
 */
import { useRef, useState } from 'react';
import { LayoutChangeEvent, PanResponder, StyleSheet, View } from 'react-native';
import { C } from './theme';

type Props = {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange?: (v: number) => void;
  onCommit?: (v: number) => void;
  /** Faixas [de, até] em unidades do valor. */
  marks?: { from: number; to: number; color: string }[];
  /** Linha de referência (ex. 100 % na velocidade). */
  center?: number;
  height?: number;
  disabled?: boolean;
  accessibilityLabel?: string;
};

const THUMB = 14;

export function HSlider({ value, min, max, step, onChange, onCommit, marks, center, height = 36, disabled, accessibilityLabel }: Props) {
  const [w, setW] = useState(0);
  const [drag, setDrag] = useState<number | null>(null);
  const live = useRef({ min, max, step, onChange, onCommit, w, disabled });
  live.current = { min, max, step, onChange, onCommit, w, disabled };
  const startX = useRef(0);
  const last = useRef(value);

  const toValue = (x: number) => {
    const { min: lo, max: hi, step: st, w: ww } = live.current;
    const f = ww > 0 ? Math.max(0, Math.min(1, x / ww)) : 0;
    let v = lo + f * (hi - lo);
    if (st) v = Math.round(v / st) * st;
    return Math.max(lo, Math.min(hi, v));
  };
  const move = (v: number) => {
    last.current = v;
    setDrag(v);
    live.current.onChange?.(v);
  };

  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => !live.current.disabled,
      onMoveShouldSetPanResponder: () => !live.current.disabled,
      onPanResponderGrant: (e) => {
        startX.current = e.nativeEvent.locationX;
        move(toValue(startX.current));
      },
      onPanResponderMove: (_e, g) => move(toValue(startX.current + g.dx)),
      onPanResponderRelease: () => {
        live.current.onCommit?.(last.current);
        setDrag(null);
      },
      onPanResponderTerminate: () => {
        live.current.onCommit?.(last.current);
        setDrag(null);
      },
      onPanResponderTerminationRequest: () => false,
    }),
  ).current;

  const v = drag ?? value;
  const span = max > min ? max - min : 1;
  const x = (u: number) => (Math.max(min, Math.min(max, u)) - min) / span * w;
  const from = center != null ? Math.min(x(center), x(v)) : 0;
  const to = center != null ? Math.max(x(center), x(v)) : x(v);

  return (
    <View
      style={[styles.hit, { height, opacity: disabled ? 0.4 : 1 }]}
      onLayout={(e: LayoutChangeEvent) => setW(e.nativeEvent.layout.width)}
      accessibilityRole="adjustable"
      accessibilityLabel={accessibilityLabel}
      {...pan.panHandlers}
    >
      <View pointerEvents="none" style={styles.track} />
      {marks?.map((m, i) => (
        <View key={i} pointerEvents="none" style={[styles.mark, { left: x(m.from), width: Math.max(2, x(m.to) - x(m.from)), backgroundColor: m.color }]} />
      ))}
      <View pointerEvents="none" style={[styles.fill, { left: from, width: Math.max(0, to - from) }]} />
      {center != null && <View pointerEvents="none" style={[styles.center, { left: x(center) - 0.5 }]} />}
      <View pointerEvents="none" style={[styles.thumb, { left: x(v) - THUMB / 2 }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  hit: { justifyContent: 'center' },
  track: { height: 4, borderRadius: 2, backgroundColor: C.track },
  mark: { position: 'absolute', height: 10, borderRadius: 3, opacity: 0.45 },
  fill: { position: 'absolute', height: 4, borderRadius: 2, backgroundColor: C.accent },
  center: { position: 'absolute', width: 1, height: 12, backgroundColor: C.border2 },
  thumb: { position: 'absolute', width: THUMB, height: THUMB, borderRadius: THUMB / 2, backgroundColor: C.text },
});
