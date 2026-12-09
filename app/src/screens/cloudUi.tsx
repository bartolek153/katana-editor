/** Peças de tela comuns às páginas da nuvem (Configurações → Nuvem / Reportar, janela Nuvem do Studio). */
import { ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, TextInputProps, View } from 'react-native';
import Reanimated from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';
import { enterItem } from '../ui/motion';
import { C } from '../ui/theme';

export function Block({ title, text, children, index = 0 }: { title: string; text?: string; children?: ReactNode; index?: number }) {
  return (
    <Reanimated.View entering={enterItem(index)} style={cs.block}>
      <Text style={cs.blockTitle}>{title}</Text>
      {!!text && <Text style={cs.hint}>{text}</Text>}
      {children}
    </Reanimated.View>
  );
}

export function Btn({ label, onPress, primary, danger, disabled, busy, small }: {
  label: string; onPress: () => void; primary?: boolean; danger?: boolean; disabled?: boolean; busy?: boolean; small?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || busy}
      accessibilityRole="button"
      accessibilityState={{ disabled: disabled || busy, busy }}
      style={[cs.btn, small && cs.btnSmall, primary && cs.btnPrimary, (disabled || busy) && { opacity: 0.45 }]}
    >
      {/* largura fixa do rótulo: o indicador entra por cima, sem mudar o tamanho do botão */}
      <Text style={[cs.btnText, small && { fontSize: 12 }, primary && { color: '#FFFFFF' }, danger && { color: '#F85149' }, busy && { opacity: 0 }]}>{label}</Text>
      {busy && <ActivityIndicator style={StyleSheet.absoluteFill} color={primary ? '#FFFFFF' : C.accent} />}
    </Pressable>
  );
}

export function Field({ label, ...p }: TextInputProps & { label: string }) {
  return (
    <View style={{ gap: 4 }}>
      <Text style={cs.label}>{label}</Text>
      <TextInput placeholderTextColor={C.faint} autoCapitalize="none" autoCorrect={false} {...p} style={[cs.input, p.multiline && cs.inputMulti, p.style]} />
    </View>
  );
}

export function Check({ label, on, onPress, disabled }: { label: string; on: boolean; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={[cs.check, disabled && { opacity: 0.45 }]}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: on, disabled }}
    >
      <View style={[cs.box, on && { backgroundColor: C.accentFill, borderColor: C.accentFill }]}>
        {on && (
          <Svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round">
            <Path d="M5 12l5 5L20 7" />
          </Svg>
        )}
      </View>
      <Text style={cs.checkText}>{label}</Text>
    </Pressable>
  );
}

export function Seg2<T extends string>({ options, value, onPick, label }: { options: [T, string][]; value: T; onPick: (v: T) => void; label?: string }) {
  return (
    <View style={{ gap: 4 }}>
      {!!label && <Text style={cs.label}>{label}</Text>}
      <View style={cs.seg}>
        {options.map(([v, t]) => (
          <Pressable key={v} onPress={() => onPick(v)} style={[cs.segBtn, v === value && cs.segOn]} accessibilityRole="button" accessibilityState={{ selected: v === value }}>
            <Text style={[cs.segText, v === value && { color: '#FFFFFF' }]} numberOfLines={1}>{t}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

/** Ícone de nuvem (estado da sincronização / tomada enviada). */
export function CloudIcon({ color, size = 18, mark }: { color: string; size?: number; mark?: 'ok' | 'off' | 'sync' | 'err' }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <Path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z" />
      {mark === 'ok' && <Path d="M9 14.5l2 2 4-4" />}
      {mark === 'off' && <Path d="M4 4l16 16" />}
      {mark === 'sync' && <Path d="M12 11v5M9.5 13.5L12 11l2.5 2.5" />}
      {mark === 'err' && <Path d="M12 11v3M12 17h.01" />}
    </Svg>
  );
}

export function ProgressBar({ fraction }: { fraction: number }) {
  return (
    <View style={cs.bar}>
      <View style={[cs.barFill, { width: `${Math.round(Math.max(0, Math.min(1, fraction)) * 100)}%` }]} />
    </View>
  );
}

export const cs = StyleSheet.create({
  block: { gap: 10, padding: 14, borderRadius: 12, backgroundColor: C.panel, maxWidth: 640 },
  blockTitle: { fontSize: 14, fontWeight: '700', color: C.text },
  title: { fontSize: 18, fontWeight: '700', color: C.text },
  hint: { fontSize: 12, lineHeight: 17, color: C.muted, maxWidth: 600 },
  small: { fontSize: 11, lineHeight: 16, color: C.faint },
  label: { fontSize: 10, fontWeight: '600', letterSpacing: 0.4, color: C.muted },
  warn: { fontSize: 12, lineHeight: 17, color: C.warn },
  err: { fontSize: 12, lineHeight: 17, color: '#F85149' },
  ok: { fontSize: 12, lineHeight: 17, color: C.ok },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  btn: { height: 44, paddingHorizontal: 14, borderRadius: 10, borderWidth: 1, borderColor: C.border2, justifyContent: 'center', alignItems: 'center' },
  btnSmall: { height: 34, paddingHorizontal: 10, borderRadius: 8 },
  btnPrimary: { backgroundColor: C.accentFill, borderColor: C.accentFill },
  btnText: { fontSize: 13, fontWeight: '600', color: C.text },
  input: { height: 44, paddingHorizontal: 12, borderRadius: 10, backgroundColor: C.control, borderWidth: 1, borderColor: C.border2, color: C.text, fontSize: 14 },
  inputMulti: { height: 96, paddingTop: 10, textAlignVertical: 'top' },
  check: { minHeight: 40, flexDirection: 'row', alignItems: 'center', gap: 10 },
  box: { width: 22, height: 22, borderRadius: 6, borderWidth: 2, borderColor: C.border2, alignItems: 'center', justifyContent: 'center' },
  checkText: { fontSize: 13, color: C.text, flexShrink: 1 },
  seg: { flexDirection: 'row', gap: 2, padding: 2, borderRadius: 10, backgroundColor: C.control, alignSelf: 'flex-start' },
  segBtn: { minWidth: 64, height: 38, paddingHorizontal: 12, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  segOn: { backgroundColor: C.accentFill },
  segText: { fontSize: 12, fontWeight: '600', color: C.text },
  bar: { height: 6, borderRadius: 3, backgroundColor: C.control, overflow: 'hidden' },
  barFill: { height: 6, backgroundColor: C.accent },
  table: { borderRadius: 10, backgroundColor: C.card },
  tRow: { flexDirection: 'row', paddingHorizontal: 12, paddingVertical: 8, gap: 12 },
  tLine: { borderTopWidth: 1, borderTopColor: C.line },
  tKey: { width: 110, fontSize: 12, color: C.muted },
  tVal: { flex: 1, fontSize: 12, fontWeight: '600', color: C.text },
});
