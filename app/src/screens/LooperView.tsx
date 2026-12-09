/**
 * Studio → Looper (looper de pedal): à esquerda os ajustes (compassos/livre, BPM, metrônomo, contagem), o loop
 * com as camadas empilhadas (forma de onda, cursor, compasso.batida) e o transporte (REC grande, ■/▶,
 * desfazer/refazer, exportar); à direita a lista das camadas (volume, mudo, solo, timbre, ajuste fino).
 * A lógica está em src/looper/ (useLooper + funções puras).
 */
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, FlatList, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { KatanaPlayer } from '../../modules/katana-player';
import { usePlayerPosition } from '../player/usePlayer';
import { LoopExport, Looper, SessionInfo } from '../looper/useLooper';
import { RenameDialog } from '../ui/RenameDialog';
import { LoopLayer, LoopSettings, RATE, barBeat, beatPeriod, countInStart, effectiveGains, fmtLen, layerName, sessionTitle } from '../looper/model';
import { C } from '../ui/theme';
import { CalButton } from '../ui/CalButton';

const RED = '#F85149';
const COLORS = ['#58A6FF', '#3FB950', '#E8B500', '#DB61A2', '#A371F7', '#F0883E', '#39C5CF', '#FF7B72'];
const colorOf = (l: Pick<LoopLayer, 'n'>) => COLORS[(l.n - 1) % COLORS.length];

type Panel = null | 'sessions' | 'export' | { layer: string };

/** Coluna principal (com `top` = a linha de cima do Studio) + lateral das camadas. */
export function LooperView({ lp, top, capturing, canTimbre, onCal }: { lp: Looper; top: React.ReactNode; capturing: boolean; canTimbre: boolean; onCal: () => void }) {
  const [panel, setPanel] = useState<Panel>(null);
  const s = lp.session;
  const layerSel = panel && typeof panel === 'object' ? s?.layers.find((l) => l.id === panel.layer) ?? null : null;
  return (
    <>
      <View style={styles.main}>
        {top}
        {!lp.available ? (
          <Text style={styles.muted}>O looper só funciona no app instalado.</Text>
        ) : (
          <>
            <SettingsStrip lp={lp} onSessions={() => setPanel('sessions')} onCal={onCal} />
            <LoopPanel lp={lp} />
            <Transport lp={lp} capturing={capturing} onExport={() => setPanel('export')} />
            {!!(lp.note || lp.busy) && (
              <Text style={styles.note} numberOfLines={2} onPress={() => lp.setNote(null)}>
                {lp.busy ?? lp.note}
              </Text>
            )}
          </>
        )}
      </View>
      <LayersSide lp={lp} canTimbre={canTimbre} onOpen={(id) => setPanel({ layer: id })} />
      <Sheet visible={panel === 'sessions'} title="Sessões do looper" onClose={() => setPanel(null)}>
        <SessionsPanel lp={lp} onDone={() => setPanel(null)} />
      </Sheet>
      <Sheet visible={panel === 'export'} title="Exportar o loop" onClose={() => setPanel(null)}>
        <ExportPanel lp={lp} />
      </Sheet>
      <Sheet visible={!!layerSel} title={layerSel ? layerName(layerSel) : ''} onClose={() => setPanel(null)}>
        {layerSel && <LayerPanel lp={lp} l={layerSel} onClose={() => setPanel(null)} />}
      </Sheet>
    </>
  );
}

// ---------------------------------------------------------------- ajustes

function SettingsStrip({ lp, onSessions, onCal }: { lp: Looper; onSessions: () => void; onCal: () => void }) {
  const s = lp.session;
  if (!s) return <View style={styles.strip}><Text style={styles.small}>Abrindo a sessão…</Text></View>;
  const st = s.settings;
  const locked = s.layers.length > 0 || !lp.canEdit;
  const bars = st.mode === 'bars';
  return (
    <View style={styles.strip}>
      <View style={styles.row}>
        <Segmented
          items={[{ id: 'bars', label: 'Compassos' }, { id: 'free', label: 'Livre' }]}
          value={st.mode}
          onChange={(m) => lp.setSettings({ mode: m as 'bars' | 'free' })}
          disabled={locked}
        />
        <Stepper label="BPM" text={String(st.bpm)} onMinus={() => lp.setSettings({ bpm: st.bpm - 1 })} onPlus={() => lp.setSettings({ bpm: st.bpm + 1 })} onLongMinus={() => lp.setSettings({ bpm: st.bpm - 10 })} onLongPlus={() => lp.setSettings({ bpm: st.bpm + 10 })} disabled={locked || !bars} />
        <Stepper label="comp." text={String(st.bars)} onMinus={() => lp.setSettings({ bars: st.bars - 1 })} onPlus={() => lp.setSettings({ bars: st.bars + 1 })} disabled={locked || !bars} />
        <Stepper label="" text={`${st.beatsPerBar}/4`} onMinus={() => lp.setSettings({ beatsPerBar: st.beatsPerBar - 1 })} onPlus={() => lp.setSettings({ beatsPerBar: st.beatsPerBar + 1 })} disabled={locked || !bars} />
      </View>
      <View style={styles.row}>
        <SmallBtn label="Metrônomo" on={bars && st.metronome} onPress={() => lp.setSettings({ metronome: !st.metronome })} disabled={!bars} />
        <SmallBtn label="Contagem" on={bars && st.countIn} onPress={() => lp.setSettings({ countIn: !st.countIn })} disabled={!bars} />
        <Stepper label="clique" text={`${Math.round(st.clickVolume * 100)}%`} onMinus={() => lp.setSettings({ clickVolume: st.clickVolume - 0.1 })} onPlus={() => lp.setSettings({ clickVolume: st.clickVolume + 0.1 })} disabled={!bars} />
        <CalButton delayMs={lp.delayMs} onPress={onCal} />
        <View style={{ flex: 1 }} />
        <SmallBtn label="Sessões" onPress={onSessions} />
      </View>
    </View>
  );
}

// ---------------------------------------------------------------- loop (camadas empilhadas)

function LoopPanel({ lp }: { lp: Looper }) {
  const s = lp.session;
  const L = s?.length ?? 0;
  const layers = s?.layers ?? [];
  const gains = useMemo(() => effectiveGains(layers), [layers]);
  const max = useMemo(() => Math.max(1e-6, ...layers.flatMap((l) => lp.peaks[l.id] ?? [0])), [layers, lp.peaks]);
  const st = s?.settings;
  const rec = lp.recordingN != null;
  const armed = lp.armedN != null;
  let title: string;
  let sub: string;
  if (lp.firstFree) {
    title = 'Gravando a 1ª camada';
    sub = 'toque REC para fechar o loop';
  } else if (!s || L <= 0) {
    title = 'Loop vazio';
    sub = st?.mode === 'free' ? 'REC começa a 1ª camada; REC de novo fecha o loop' : `REC: ${st?.countIn ? 'contagem de 1 compasso, depois ' : ''}${st?.bars} compassos a ${st?.bpm} BPM`;
  } else {
    title = lp.dir ? sessionTitle(lp.dir, s?.title) : 'Loop';
    sub = `${st?.mode === 'bars' ? `${st.bars} comp. · ${st.bpm} BPM · ` : ''}${fmtLen(L)} · ${layers.length} ${layers.length === 1 ? 'camada' : 'camadas'}`;
  }
  return (
    <View style={styles.loop}>
      <View style={[styles.row, { gap: 8 }]}>
        <Text style={[styles.waveTitle, (rec || lp.firstFree) && { color: RED }]} numberOfLines={1}>{title}</Text>
        <Text style={[styles.small, { flex: 1 }]} numberOfLines={1}>{sub}</Text>
        {L > 0 && st && <Counter L={L} st={st} countIn={lp.countingIn} />}
        {lp.firstFree && <Elapsed t0={lp.firstFree.t0} />}
      </View>
      <View style={styles.lanes}>
        {L > 0 && st?.mode === 'bars' && <Grid L={L} bpm={st.bpm} beatsPerBar={st.beatsPerBar} />}
        {[...layers].reverse().map((l) => {
          const i = layers.indexOf(l);
          return (
            <View key={l.id} style={[styles.lane, gains[i] === 0 && { opacity: 0.3 }]}>
              <Bars peaks={lp.peaks[l.id] ?? []} color={colorOf(l)} max={max} gain={Math.max(gains[i], 0.15)} />
            </View>
          );
        })}
        {(rec || armed || lp.firstFree) && (
          <View style={[styles.lane, styles.recLane, armed && !rec && styles.armedLane]}>
            <Text style={styles.recLaneText} numberOfLines={1}>
              {lp.firstFree
                ? '● gravando'
                : rec
                  ? `● Camada ${lp.recordingN} gravando${lp.queued ? ` · +${lp.queued} na fila` : ''}`
                  : lp.countingIn
                    ? `Contagem… Camada ${lp.armedN} começa no 1`
                    : `Camada ${lp.armedN} começa na próxima volta`}
            </Text>
          </View>
        )}
        {!layers.length && !rec && !armed && !lp.firstFree && (
          <Text style={[styles.small, { margin: 'auto', textAlign: 'center' }]}>
            Toque REC e toque a guitarra. Cada nova camada grava por cima na volta seguinte.
          </Text>
        )}
        {L > 0 && <LoopCursor L={L} />}
      </View>
    </View>
  );
}

/** Linhas dos compassos (e batidas, se couberem). */
const Grid = memo(function Grid({ L, bpm, beatsPerBar }: { L: number; bpm: number; beatsPerBar: number }) {
  const per = beatPeriod(bpm);
  const beats = Math.round(L / per);
  const lines: { x: number; bar: boolean }[] = [];
  for (let k = 1; k < beats; k++) {
    const bar = k % beatsPerBar === 0;
    if (!bar && beats > 48) continue;
    lines.push({ x: (k * per) / L, bar });
  }
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {lines.map((g, i) => (
        <View key={i} style={[styles.gridLine, { left: `${g.x * 100}%`, opacity: g.bar ? 0.5 : 0.18 }]} />
      ))}
    </View>
  );
});

/** Só o cursor redesenha 30 vezes por segundo. */
function LoopCursor({ L }: { L: number }) {
  const pos = usePlayerPosition();
  const f = pos ? (((pos.frame % L) + L) % L) / L : 0;
  return <View style={[styles.cursor, { left: `${f * 100}%` }]} pointerEvents="none" />;
}

function Counter({ L, st, countIn }: { L: number; st: LoopSettings; countIn: boolean }) {
  const pos = usePlayerPosition();
  const f = pos ? ((pos.frame % L) + L) % L : 0;
  let text: string;
  if (st.mode === 'free') text = `${(f / RATE).toFixed(1).replace('.', ',')} s`;
  else if (countIn) {
    const b = Math.floor((f - countInStart(st)) / beatPeriod(st.bpm) + 1e-6) + 1;
    text = b >= 1 && b <= st.beatsPerBar ? `– ${b}` : '–';
  } else {
    const bb = barBeat(f, st);
    text = `${bb.bar}.${bb.beat}`;
  }
  return <Text style={styles.counter}>{text}</Text>;
}

function Elapsed({ t0 }: { t0: number }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => tick((x) => x + 1), 100);
    return () => clearInterval(id);
  }, []);
  const s = KatanaPlayer ? Math.max(0, (KatanaPlayer.nowNs() - t0) / 1e9) : 0;
  return <Text style={[styles.counter, { color: RED }]}>{s.toFixed(1).replace('.', ',')} s</Text>;
}

const Bars = memo(function Bars({ peaks, color, max, gain }: { peaks: number[]; color: string; max: number; gain: number }) {
  return (
    <View style={styles.bars} pointerEvents="none">
      {peaks.map((v, i) => (
        <View key={i} style={[styles.bar, { backgroundColor: color, height: `${Math.max(4, Math.min(100, Math.sqrt(v / max) * gain * 100))}%` }]} />
      ))}
    </View>
  );
});

// ---------------------------------------------------------------- transporte

function Transport({ lp, capturing, onExport }: { lp: Looper; capturing: boolean; onExport: () => void }) {
  const s = lp.session;
  const L = s?.length ?? 0;
  const rec = lp.recordingN != null;
  const armed = lp.armedN != null;
  const recording = rec || armed || !!lp.firstFree;
  let recLabel = 'REC';
  if (lp.firstFree) recLabel = 'Fechar';
  else if (armed) recLabel = 'Armado';
  else if (rec) recLabel = '+1';
  const recDisabled = !s || !capturing || armed || !!lp.busy;
  let status: string;
  if (!capturing) status = 'Amp desconectado: sem captura';
  else if (lp.firstFree) status = 'REC fecha o loop · ■ fecha sem tocar';
  else if (rec) status = lp.queued ? 'a próxima camada já está na fila' : 'REC: mais uma camada na volta seguinte · ■ termina aqui';
  else if (armed) status = lp.countingIn ? 'contagem…' : 'esperando a volta · ■ cancela';
  else if (L <= 0) status = s?.settings.mode === 'free' ? 'loop livre: REC abre, REC fecha' : 'REC começa (com contagem)';
  else status = lp.playing ? 'REC: nova camada na volta seguinte' : 'parado · ▶ toca · REC grava do começo';
  const stopIcon = recording || lp.playing;
  return (
    <View style={styles.transport}>
      <Pressable
        onPress={lp.recPress}
        disabled={recDisabled}
        accessibilityRole="button"
        accessibilityLabel={lp.firstFree ? 'Fechar o loop' : rec ? 'Mais uma camada na volta seguinte' : 'Gravar camada'}
        style={[styles.recBtn, recording && styles.recBtnOn, recDisabled && { opacity: 0.45 }]}
      >
        {recLabel === 'REC' ? <View style={styles.recIcon} /> : <Text style={styles.recBtnText}>{recLabel}</Text>}
      </Pressable>
      <Pressable
        onPress={lp.stopPress}
        disabled={!s || (L <= 0 && !recording)}
        style={[styles.playBtn, !s || (L <= 0 && !recording) ? { opacity: 0.35 } : null]}
        accessibilityLabel={stopIcon ? 'Parar' : 'Tocar o loop'}
      >
        {stopIcon ? <View style={styles.stopIcon} /> : <Text style={styles.playIcon}>▶</Text>}
      </Pressable>
      <Text style={[styles.small, { flex: 1 }]} numberOfLines={2}>{status}</Text>
      <SmallBtn label="↶ Desfazer" onPress={lp.undo} disabled={!lp.canEdit || !s?.layers.length} />
      <SmallBtn label="↷ Refazer" onPress={lp.redo} disabled={!lp.canEdit || !s?.redo.length} />
      <SmallBtn label="Exportar" onPress={onExport} disabled={!s?.layers.length || recording} />
    </View>
  );
}

// ---------------------------------------------------------------- lateral: camadas

function LayersSide({ lp, canTimbre, onOpen }: { lp: Looper; canTimbre: boolean; onOpen: (id: string) => void }) {
  const s = lp.session;
  const layers = useMemo(() => [...(s?.layers ?? [])].reverse(), [s?.layers]);
  return (
    <View style={styles.side}>
      <Text style={styles.sideTitle}>Camadas · {s?.layers.length ?? 0}</Text>
      <FlatList
        data={layers}
        keyExtractor={(l) => l.id}
        ListEmptyComponent={<Text style={styles.empty}>Nenhuma camada. Cada camada guarda o timbre do amp na hora em que foi gravada.</Text>}
        renderItem={({ item: l }) => (
          <View style={[styles.item, (l.muted || (s!.layers.some((x) => x.solo && !x.muted) && !l.solo)) && { opacity: 0.55 }]}>
            <Pressable style={[styles.row, { gap: 6 }]} onPress={() => onOpen(l.id)} accessibilityLabel={`${layerName(l)}: ajustes`}>
              <View style={[styles.dot, { backgroundColor: colorOf(l) }]} />
              <Text style={[styles.itemTitle, { flex: 1 }]} numberOfLines={1}>{layerName(l)}</Text>
              <Text style={styles.small} numberOfLines={1}>{l.timbre ? l.timbre.name : 'sem timbre'}</Text>
              <Text style={styles.more}>⋯</Text>
            </Pressable>
            <View style={[styles.row, { gap: 4 }]}>
              <Tiny label="M" on={l.muted} onPress={() => lp.toggleMute(l.id)} warn accessibilityLabel="Mudo" />
              <Tiny label="S" on={l.solo} onPress={() => lp.toggleSolo(l.id)} accessibilityLabel="Solo" />
              <Tiny label="−" onPress={() => lp.setGain(l.id, l.gain - 0.1)} accessibilityLabel="Volume menos" />
              <Text style={styles.vol} onPress={() => lp.setGain(l.id, 1)}>{Math.round(l.gain * 100)}%</Text>
              <Tiny label="+" onPress={() => lp.setGain(l.id, l.gain + 0.1)} accessibilityLabel="Volume mais" />
              <View style={{ flex: 1 }} />
              <Tiny label="Timbre" onPress={() => lp.useTimbre(l.id)} disabled={!canTimbre || !l.timbre} accessibilityLabel="Usar este timbre" />
            </View>
          </View>
        )}
      />
    </View>
  );
}

function LayerPanel({ lp, l, onClose }: { lp: Looper; l: LoopLayer; onClose: () => void }) {
  const src = l.src;
  const [val, setVal] = useState(src?.nudgeMs ?? 0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => setVal(src?.nudgeMs ?? 0), [l.id, src?.nudgeMs]);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const change = (v: number) => {
    const nv = Math.max(-200, Math.min(200, v));
    setVal(nv);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => lp.setNudge(l.id, nv), 350);
  };
  const free = !!src && !src.output;
  return (
    <View style={{ gap: 10 }}>
      <Text style={styles.line}>
        {l.timbre ? `Timbre: ${l.timbre.name}` : 'Sem timbre guardado'}
        {src ? ` · ${free ? 'loop livre (sem atraso)' : `atraso ${Math.round(src.delayMs)} ms (${src.outputLabel}${src.calibrated ? '' : ', sem calibração'})`}` : ''}
      </Text>
      {src && (
        <>
          <Text style={styles.small}>Ajuste fino de ouvido: + adianta a guitarra desta camada no loop (refaz o recorte da gravação).</Text>
          <View style={styles.row}>
            <SmallBtn label="−10" onPress={() => change(val - 10)} disabled={!lp.canEdit} />
            <SmallBtn label="−1" onPress={() => change(val - 1)} disabled={!lp.canEdit} />
            <Text style={styles.alignVal} onPress={() => change(0)} accessibilityLabel="Ajuste fino; toque para zerar">
              {val > 0 ? '+' : ''}
              {val} ms
            </Text>
            <SmallBtn label="+1" onPress={() => change(val + 1)} disabled={!lp.canEdit} />
            <SmallBtn label="+10" onPress={() => change(val + 10)} disabled={!lp.canEdit} />
            <SmallBtn label="Usar no fone" onPress={() => lp.applyNudgeToOutput(l.id)} disabled={free || val === 0 || !!lp.busy} />
          </View>
        </>
      )}
      <View style={styles.row}>
        <SmallBtn label="Usar este timbre" onPress={() => lp.useTimbre(l.id)} disabled={!l.timbre} />
        <View style={{ flex: 1 }} />
        <SmallBtn
          label="Apagar camada"
          danger
          disabled={!lp.canEdit}
          onPress={() =>
            Alert.alert(`Apagar ${layerName(l)}?`, 'Não dá para refazer (para tirar só a última, use Desfazer).', [
              { text: 'Cancelar', style: 'cancel' },
              { text: 'Apagar', style: 'destructive', onPress: () => { lp.deleteLayer(l.id); onClose(); } },
            ])
          }
        />
      </View>
    </View>
  );
}

// ---------------------------------------------------------------- janelas

function SessionsPanel({ lp, onDone }: { lp: Looper; onDone: () => void }) {
  const [renaming, setRenaming] = useState<{ dir: string; title: string } | null>(null);
  useEffect(() => {
    lp.refreshSessions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <View style={{ gap: 8, maxHeight: 280 }}>
 <RenameDialog
        heading="Renomear loop"
        initial={renaming?.title ?? null}
        allowEmpty
        emptyHint="Nome (vazio = data e hora)"
        onClose={() => setRenaming(null)}
        onSave={(t) => {
          if (renaming) lp.renameSession(renaming.dir, t);
          setRenaming(null);
        }}
      />
      <SmallBtn label="+ Nova sessão (mesmos ajustes)" on onPress={() => { lp.createSession(); onDone(); }} disabled={!lp.canEdit} />
      <FlatList
        data={lp.sessions}
        keyExtractor={(x) => x.dir}
        renderItem={({ item }) => {
          const on = item.dir === lp.dir;
          return (
            <View style={[styles.item, on && styles.itemOn, styles.row]}>
              <Pressable style={{ flex: 1 }} onPress={() => { lp.openSession(item.dir); onDone(); }} disabled={on || !lp.canEdit}>
                <Text style={styles.itemTitle}>{sessionTitle(item.name, on ? lp.session?.title : item.title)}{on ? ' · aberta' : ''}</Text>
                <Text style={styles.small}>{sessionSub(item)}</Text>
              </Pressable>
              <SmallBtn label="Renomear" onPress={() => setRenaming({ dir: item.dir, title: (on ? lp.session?.title : item.title) ?? '' })} />
              <SmallBtn
                label="Apagar"
                danger
                onPress={() =>
                  Alert.alert(`Apagar ${sessionTitle(item.name, item.title)}?`, 'As camadas e as gravações da sessão são apagadas.', [
                    { text: 'Cancelar', style: 'cancel' },
                    { text: 'Apagar', style: 'destructive', onPress: () => lp.deleteSession(item.dir) },
                  ])
                }
              />
            </View>
          );
        }}
      />
    </View>
  );
}

/** "3 camadas · 8,0 s · 120 BPM · 4,2 MB". */
export function sessionSub(x: SessionInfo): string {
  const parts: string[] = [];
  if (x.layers != null) parts.push(x.layers === 1 ? '1 camada' : `${x.layers} camadas`);
  if (x.length) parts.push(fmtLen(x.length));
  if (x.bpm) parts.push(`${x.bpm} BPM`);
  parts.push(`${(x.bytes / 1e6).toFixed(1).replace('.', ',')} MB`);
  return parts.join(' · ');
}

const REPEATS = [1, 2, 4, 8, 16];

function ExportPanel({ lp }: { lp: Looper }) {
  const [repeats, setRepeats] = useState(4);
  const [format, setFormat] = useState<LoopExport['format']>('m4a');
  const [busy, setBusy] = useState<null | 'share' | 'save'>(null);
  const [m, setM] = useState<string | null>(null);
  const L = lp.session?.length ?? 0;
  const seconds = (L * repeats) / RATE;
  const mb = (seconds * (format === 'wav' ? 192000 : 24000)) / 1e6;
  const go = async (action: 'share' | 'save') => {
    setBusy(action);
    setM(null);
    try {
      const f = await lp.exportLoop({ repeats, format });
      if (action === 'share') KatanaPlayer!.shareFile(f.path, f.mime, f.name);
      else {
        await KatanaPlayer!.saveToMusic(f.path, f.name, f.mime);
        setM(`Salvo em Música/Katana Editor/${f.name}`);
      }
    } catch (e) {
      setM('Erro: ' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(null);
    }
  };
  return (
    <View style={{ gap: 10 }}>
      <Text style={styles.small}>Repetir o loop (camadas com o volume/mudo/solo de agora)</Text>
      <View style={styles.row}>
        {REPEATS.map((r) => (
          <SmallBtn key={r} label={`${r}×`} on={repeats === r} onPress={() => setRepeats(r)} />
        ))}
        <Text style={styles.small}>{fmtLen(L * repeats)}</Text>
      </View>
      <Text style={styles.small}>Formato</Text>
      <View style={styles.row}>
        <SmallBtn label="M4A (AAC, menor)" on={format === 'm4a'} onPress={() => setFormat('m4a')} />
        <SmallBtn label="WAV (sem perda)" on={format === 'wav'} onPress={() => setFormat('wav')} />
        <Text style={styles.small}>≈ {mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB</Text>
      </View>
      <View style={[styles.row, { marginTop: 4 }]}>
        <SmallBtn label={busy === 'share' ? 'Preparando…' : 'Compartilhar…'} onPress={() => go('share')} disabled={!!busy} on />
        <SmallBtn label={busy === 'save' ? 'Salvando…' : 'Salvar em Música'} onPress={() => go('save')} disabled={!!busy} />
      </View>
      {!!m && <Text style={[styles.line, m.startsWith('Erro') && { color: RED }]}>{m}</Text>}
    </View>
  );
}

function Sheet({ visible, title, onClose, children }: { visible: boolean; title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <Modal transparent visible={visible} animationType="fade" onRequestClose={onClose} supportedOrientations={['landscape', 'portrait']}>
      <View style={styles.sheetBg}>
        <View style={styles.sheet}>
          <View style={styles.row}>
            <Text style={[styles.sheetTitle, { flex: 1 }]}>{title}</Text>
            <SmallBtn label="Fechar" onPress={onClose} />
          </View>
          {visible && children}
        </View>
      </View>
    </Modal>
  );
}

// ---------------------------------------------------------------- controles

function Segmented({ items, value, onChange, disabled }: { items: { id: string; label: string }[]; value: string; onChange: (id: string) => void; disabled?: boolean }) {
  return (
    <View style={[styles.seg, disabled && { opacity: 0.45 }]} accessibilityRole="tablist">
      {items.map((it) => (
        <Pressable key={it.id} onPress={() => onChange(it.id)} disabled={disabled} style={[styles.segItem, value === it.id && styles.segOn]} accessibilityRole="tab" accessibilityState={{ selected: value === it.id }}>
          <Text style={[styles.btnText, value === it.id && { color: '#fff' }]}>{it.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

function Stepper({ label, text, onMinus, onPlus, onLongMinus, onLongPlus, disabled }: {
  label: string; text: string; onMinus: () => void; onPlus: () => void; onLongMinus?: () => void; onLongPlus?: () => void; disabled?: boolean;
}) {
  return (
    <View style={[styles.stepper, disabled && { opacity: 0.4 }]}>
      <Pressable onPress={onMinus} onLongPress={onLongMinus} disabled={disabled} style={styles.stepBtn} accessibilityLabel={`${label} menos`}>
        <Text style={styles.stepText}>−</Text>
      </Pressable>
      <Text style={styles.stepVal}>
        {!!label && <Text style={styles.small}>{label} </Text>}
        {text}
      </Text>
      <Pressable onPress={onPlus} onLongPress={onLongPlus} disabled={disabled} style={styles.stepBtn} accessibilityLabel={`${label} mais`}>
        <Text style={styles.stepText}>+</Text>
      </Pressable>
    </View>
  );
}

function SmallBtn({ label, onPress, disabled, on, danger }: { label: string; onPress: () => void; disabled?: boolean; on?: boolean; danger?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled, selected: on }}
      style={[styles.btn, on && styles.btnOn, disabled && { opacity: 0.4 }]}
    >
      <Text style={[styles.btnText, on && { color: '#fff' }, danger && { color: RED }]}>{label}</Text>
    </Pressable>
  );
}

function Tiny({ label, onPress, on, warn, disabled, accessibilityLabel }: { label: string; onPress: () => void; on?: boolean; warn?: boolean; disabled?: boolean; accessibilityLabel: string }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected: on, disabled }}
      style={[styles.tiny, on && { backgroundColor: warn ? C.warn : C.accentFill }, disabled && { opacity: 0.35 }]}
    >
      <Text style={[styles.tinyText, on && { color: warn ? '#000' : '#fff' }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  main: { flex: 1, gap: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  strip: { gap: 6, padding: 8, borderRadius: 12, backgroundColor: C.panel },
  seg: { flexDirection: 'row', height: 30, borderRadius: 8, backgroundColor: C.control, overflow: 'hidden' },
  segItem: { paddingHorizontal: 10, justifyContent: 'center' },
  segOn: { backgroundColor: C.accentFill },
  stepper: { flexDirection: 'row', alignItems: 'center', height: 30, borderRadius: 8, backgroundColor: C.control },
  stepBtn: { width: 28, height: 30, alignItems: 'center', justifyContent: 'center' },
  stepText: { color: C.text, fontSize: 16, fontWeight: '700' },
  stepVal: { color: C.text, fontSize: 12, fontWeight: '700', minWidth: 44, textAlign: 'center', fontVariant: ['tabular-nums'] },
  loop: { flex: 1, minHeight: 90, gap: 4, padding: 8, borderRadius: 12, backgroundColor: C.panel },
  waveTitle: { color: C.text, fontSize: 13, fontWeight: '700' },
  counter: { color: C.accent, fontSize: 16, fontWeight: '700', fontVariant: ['tabular-nums'], minWidth: 48, textAlign: 'right' },
  lanes: { flex: 1, gap: 2, borderRadius: 6, backgroundColor: C.card, overflow: 'hidden', padding: 2 },
  lane: { flex: 1, maxHeight: 40, minHeight: 6, borderRadius: 3 },
  recLane: { backgroundColor: 'rgba(248,81,73,0.18)', borderWidth: 1, borderColor: RED, justifyContent: 'center', paddingHorizontal: 8, minHeight: 18 },
  armedLane: { backgroundColor: 'transparent', borderStyle: 'dashed' },
  recLaneText: { color: RED, fontSize: 11, fontWeight: '700' },
  gridLine: { position: 'absolute', top: 0, bottom: 0, width: 1, backgroundColor: C.border2 },
  cursor: { position: 'absolute', top: 0, bottom: 0, width: 2, marginLeft: -1, backgroundColor: '#fff' },
  bars: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, flexDirection: 'row', alignItems: 'center', gap: 1 },
  bar: { flex: 1, borderRadius: 1, minWidth: 1 },
  transport: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  recBtn: { width: 56, height: 56, borderRadius: 28, borderWidth: 2, borderColor: C.border2, alignItems: 'center', justifyContent: 'center', backgroundColor: C.control },
  recBtnOn: { borderColor: RED, backgroundColor: 'rgba(248,81,73,0.18)' },
  recIcon: { width: 24, height: 24, borderRadius: 12, backgroundColor: RED },
  recBtnText: { color: RED, fontSize: 13, fontWeight: '800' },
  stopIcon: { width: 16, height: 16, borderRadius: 3, backgroundColor: '#fff' },
  playBtn: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: C.accentFill },
  playIcon: { color: '#fff', fontSize: 16, fontWeight: '700' },
  note: { color: C.muted, fontSize: 12 },
  side: { width: 270, gap: 6, padding: 8, borderRadius: 12, backgroundColor: C.panel },
  sideTitle: { color: C.text, fontSize: 13, fontWeight: '700', paddingHorizontal: 2, paddingVertical: 4 },
  item: { paddingVertical: 7, paddingHorizontal: 8, borderRadius: 8, backgroundColor: C.card, marginBottom: 6, gap: 6 },
  itemOn: { backgroundColor: C.control, borderWidth: 1, borderColor: C.accentFill },
  itemTitle: { color: C.text, fontSize: 13, fontWeight: '600' },
  dot: { width: 10, height: 10, borderRadius: 5 },
  more: { color: C.muted, fontSize: 16, fontWeight: '700', paddingHorizontal: 2 },
  vol: { color: C.text, fontSize: 12, fontWeight: '700', minWidth: 38, textAlign: 'center', fontVariant: ['tabular-nums'] },
  tiny: { minWidth: 28, height: 26, paddingHorizontal: 6, borderRadius: 6, alignItems: 'center', justifyContent: 'center', backgroundColor: C.control },
  tinyText: { color: C.text, fontSize: 12, fontWeight: '700' },
  empty: { color: C.muted, fontSize: 12, padding: 8, lineHeight: 17 },
  alignVal: { color: C.accent, fontSize: 14, fontWeight: '700', minWidth: 64, textAlign: 'center', fontVariant: ['tabular-nums'] },
  small: { color: C.faint, fontSize: 11 },
  muted: { color: C.muted, fontSize: 13, textAlign: 'center', margin: 'auto' },
  line: { color: C.text, fontSize: 13, lineHeight: 19 },
  btn: { height: 30, paddingHorizontal: 10, borderRadius: 8, justifyContent: 'center', backgroundColor: C.control },
  btnOn: { backgroundColor: C.accentFill },
  btnText: { color: C.text, fontSize: 12, fontWeight: '600' },
  sheetBg: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'center' },
  sheet: { width: 520, maxWidth: '94%', maxHeight: '94%', backgroundColor: C.panel, borderRadius: 14, padding: 14, gap: 10, borderWidth: 1, borderColor: C.line },
  sheetTitle: { color: C.text, fontSize: 17, fontWeight: '700' },
});
