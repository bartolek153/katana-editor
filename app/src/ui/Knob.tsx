/**
 * Knob: arrastar para cima/baixo muda o valor; tocar no número abre o teclado para digitar.
 * `compact` = versão menor para painéis com muitos knobs (EQ, SOLO).
 */
import { useEffect, useRef } from 'react';
import { PanResponder, StyleSheet, Text, View } from 'react-native';
import Reanimated, { useAnimatedProps, useSharedValue, withTiming } from 'react-native-reanimated';
import Svg, { Circle } from 'react-native-svg';
import { EditableValue } from './EditableValue';
import { EASE } from './motion';
import { C } from './theme';

const AnimatedCircle = Reanimated.createAnimatedComponent(Circle);
const ARC = 94.25; // 270° de um círculo de raio 20

export type ValueProps = {
  label: string;
  value: number;
  min: number;
  max: number;
  text: string;
  numeric?: boolean;
  draft: () => string;
  parse: (txt: string) => number | null;
  onChange: (v: number) => void;
};

/** Arrasto vertical -> valor (160 px = curso todo; listas curtas andam um passo a cada ~24 px). */
export function useDragValue(value: number, min: number, max: number, onChange: (v: number) => void, pxFull = 160) {
  const start = useRef(value);
  const dragging = useRef(false);
  const live = useRef({ value, min, max, onChange });
  live.current = { value, min, max, onChange };
  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dy) > 4 && Math.abs(g.dy) > Math.abs(g.dx),
      onPanResponderGrant: () => {
        dragging.current = true;
        start.current = live.current.value;
      },
      onPanResponderMove: (_e, g) => {
        const { min: lo, max: hi, onChange: cb } = live.current;
        const range = hi - lo;
        const perPx = range <= 8 ? 1 / 24 : range / pxFull;
        const v = Math.max(lo, Math.min(hi, Math.round(start.current - g.dy * perPx)));
        if (v !== live.current.value) cb(v);
      },
      onPanResponderRelease: () => {
        dragging.current = false;
      },
      onPanResponderTerminate: () => {
        dragging.current = false;
      },
      onPanResponderTerminationRequest: () => false,
    }),
  ).current;
  return { pan, dragging };
}

export function Knob({ label, value, min, max, text, numeric = true, draft, parse, onChange, compact = false }: ValueProps & { compact?: boolean }) {
  const size = compact ? 46 : 68;
  const { pan, dragging } = useDragValue(value, min, max, onChange);

  const frac = max > min ? (value - min) / (max - min) : 0;
  // arco: segue o dedo durante o arrasto; anima quando o valor muda por outro motivo (patch, digitação)
  const shown = useSharedValue(frac);
  useEffect(() => {
    shown.value = dragging.current ? frac : withTiming(frac, { duration: 320, easing: EASE });
  }, [frac, shown, dragging]);
  const arcProps = useAnimatedProps(() => ({ strokeDashoffset: ARC * (1 - shown.value) }));

  return (
    <View style={[styles.wrap, compact && styles.wrapCompact]} {...pan.panHandlers}>
      <Text style={[styles.label, compact && styles.labelCompact]} numberOfLines={2}>
        {label}
      </Text>
      <View style={{ width: size, height: size }}>
        <Svg width={size} height={size} viewBox="0 0 52 52">
          <Circle cx={26} cy={26} r={20} fill="none" stroke={C.track} strokeWidth={5} strokeLinecap="round"
            strokeDasharray={`${ARC} 200`} transform="rotate(135 26 26)" />
          {/* traço de comprimento ARC deslocado por (1 - frac)·ARC = arco visível frac·ARC */}
          <AnimatedCircle cx={26} cy={26} r={20} fill="none" stroke={C.accent} strokeWidth={5} strokeLinecap="round"
            strokeDasharray={`${ARC} 400`} animatedProps={arcProps} transform="rotate(135 26 26)" />
        </Svg>
        <View style={styles.center}>
          <EditableValue
            label={label}
            value={value}
            text={text}
            numeric={numeric}
            fontSize={compact ? 10 : 12}
            inputWidth={compact ? 56 : 62}
            draft={draft}
            parse={parse}
            onChange={onChange}
          />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { width: 84, alignItems: 'center', gap: 4 },
  wrapCompact: { width: 72, gap: 2 },
  label: { height: 26, fontSize: 10, fontWeight: '600', letterSpacing: 0.4, color: C.muted, textAlign: 'center', textAlignVertical: 'bottom' },
  labelCompact: { height: 22, fontSize: 9, letterSpacing: 0.3 },
  center: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
});
