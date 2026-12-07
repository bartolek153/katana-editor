/**
 * Aba Studio provisória: testes de validação da gravação (PLANO_GRAVACAO.md, etapas 1–3).
 * Diagnóstico = interfaces de áudio USB; Gravar = captura crua do endpoint isócrono 0x8E num arquivo
 * (puxado com adb para analisar no PC). Some quando a aba Studio de verdade for construída.
 */
import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { AudioInfo, KatanaUsb, RecordSummary } from '../../modules/katana-usb';
import { C } from '../ui/theme';

const hex = (n: number) => '0x' + n.toString(16).toUpperCase().padStart(2, '0');
const TYPES = ['ctrl', 'iso', 'bulk', 'int'];

export function StudioTestTab({ insetLeft, insetRight }: { insetLeft: number; insetRight: number }) {
  const [info, setInfo] = useState<AudioInfo | null>(null);
  const [rec, setRec] = useState<{ s: RecordSummary; path: string } | null>(null);
  const [busy, setBusy] = useState<null | { seconds: number; t0: number }>(null);
  const [err, setErr] = useState('');
  const [, tick] = useState(0);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => () => { if (timer.current) clearInterval(timer.current); }, []);

  const diag = async () => {
    setErr('');
    try {
      if (!KatanaUsb) throw new Error('módulo USB indisponível');
      setInfo(await KatanaUsb.audioInfo());
    } catch (e) {
      setErr(String(e));
    }
  };

  const record = async (seconds: number) => {
    setErr('');
    setRec(null);
    setBusy({ seconds, t0: Date.now() });
    timer.current = setInterval(() => tick((x) => x + 1), 500);
    try {
      if (!KatanaUsb) throw new Error('módulo USB indisponível');
      const r = await KatanaUsb.recordTest(seconds);
      setRec({ s: JSON.parse(r.summary), path: r.path });
    } catch (e) {
      setErr(String(e));
    } finally {
      if (timer.current) clearInterval(timer.current);
      timer.current = null;
      setBusy(null);
    }
  };

  const elapsed = busy ? Math.floor((Date.now() - busy.t0) / 1000) : 0;

  return (
    <ScrollView contentContainerStyle={[styles.root, { paddingLeft: 16 + insetLeft, paddingRight: 16 + insetRight }]}>
      <View style={styles.row}>
        <Btn label="Diagnóstico" onPress={diag} disabled={!!busy} />
        <Btn label="Gravar 10 s" onPress={() => record(10)} disabled={!!busy} primary />
        <Btn label="Gravar 10 min" onPress={() => record(600)} disabled={!!busy} />
        <Btn label="Parar" onPress={() => KatanaUsb?.stopRecordTest()} disabled={!busy} />
        {busy && (
          <Text style={styles.status}>
            Gravando… {elapsed} / {busy.seconds} s — toque a guitarra (e mexa nos knobs no teste longo)
          </Text>
        )}
      </View>
      {!!err && <Text style={styles.err}>{err}</Text>}
      <View style={styles.cols}>
        {rec && <Summary s={rec.s} path={rec.path} />}
        {info && (
          <View style={styles.card}>
            <Text style={styles.h}>Interfaces USB</Text>
            <Text style={styles.line}>
              Tomar interface 1 (saída): {info.claims['1'] ? 'ok' : 'FALHOU'} · 2 (captura): {info.claims['2'] ? 'ok' : 'FALHOU'}
            </Text>
            {info.interfaces.map((i) => (
              <Text key={`${i.id}-${i.alt}`} style={styles.mono}>
                if {i.id} alt {i.alt} cls {hex(i.cls)}/{hex(i.sub)}
                {i.endpoints.map((e) => `  ${hex(e.address)} ${TYPES[e.type]} ${e.maxPacket}B int ${e.interval}`).join('')}
              </Text>
            ))}
          </View>
        )}
      </View>
    </ScrollView>
  );
}

function Summary({ s, path }: { s: RecordSummary; path: string }) {
  const expected = Math.round(s.seconds * 48000);
  const good = s.ok && s.errors === 0 && s.xferErrors === 0 && s.misaligned === 0 && s.absurd === 0 && Math.abs(s.rate - 48000) < 48;
  return (
    <View style={styles.card}>
      <Text style={[styles.h, { color: good ? C.ok : C.warn }]}>{good ? 'Captura OK' : s.ok ? 'Captura com problemas' : 'Falhou'}</Text>
      {!!s.error && <Text style={styles.err}>{s.error}</Text>}
      <Text style={styles.line}>
        {s.seconds.toFixed(1)} s · {s.frames} quadros (esperado ~{expected}) · taxa {s.rate.toFixed(0)} Hz
      </Text>
      <Text style={styles.line}>
        pacotes {s.packets} · vazios {s.empty} · com erro {s.errors}
        {s.errors ? ` (1º status ${s.firstErr})` : ''} · transf. com erro {s.xferErrors}
      </Text>
      <Text style={styles.line}>
        tamanho {s.minLen}–{s.maxLen} B (máx {s.maxPacket}, intervalo {s.interval}) · desalinhados {s.misaligned} · valores absurdos {s.absurd}
      </Text>
      <Text style={styles.line}>
        pico: 1 {fmt(s.peakDb[0])} · 2 {fmt(s.peakDb[1])} · 3 {fmt(s.peakDb[2])} · 4 {fmt(s.peakDb[3])} dBFS
      </Text>
      <Text style={styles.mono}>{path}</Text>
    </View>
  );
}

const fmt = (v: number) => (v < -200 ? '−∞' : v.toFixed(1));

function Btn({ label, onPress, disabled, primary }: { label: string; onPress: () => void; disabled?: boolean; primary?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      style={[styles.btn, primary && styles.btnPrimary, disabled && { opacity: 0.4 }]}
    >
      <Text style={styles.btnText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { paddingVertical: 12, gap: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  cols: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  btn: { height: 38, paddingHorizontal: 14, borderRadius: 9, justifyContent: 'center', backgroundColor: C.control, borderWidth: 1, borderColor: C.border },
  btnPrimary: { backgroundColor: C.accentFill, borderColor: C.accentFill },
  btnText: { color: C.text, fontSize: 13, fontWeight: '600' },
  status: { color: C.accent, fontSize: 13 },
  err: { color: '#FF7B72', fontSize: 13 },
  card: { flex: 1, backgroundColor: C.panel, borderRadius: 12, borderWidth: 1, borderColor: C.line, padding: 12, gap: 4 },
  h: { color: C.text, fontSize: 14, fontWeight: '700', marginBottom: 4 },
  line: { color: C.muted, fontSize: 13 },
  mono: { color: C.faint, fontSize: 11, fontFamily: 'monospace' },
});
