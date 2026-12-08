/**
 * Rotina de estudo (EXPERIMENTAL): 30 min por dia, ciclo A → B → C → livre, com o plano da semana (tom,
 * posições CAGED, grupos de cordas). Estrutura do e-book do usuário; ver src/routine/model.ts.
 * Esquerda: dia, sequência, plano da semana. Direita: sessão (cronômetro por exercício) e os exercícios do dia,
 * cada um com a sua ferramenta (digitações sorteadas, braço com a escala, tríades, campo harmônico, divisões)
 * e metrônomo com BPM guardado por exercício.
 */
import { useEffect, useRef, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Line, Rect, Text as SvgText } from 'react-native-svg';
import {
  BLOCKS, CAGED, Caged, DAYS, DayId, Item, MODES, ModeId, NOTE_NAMES, PROGRESSION_TIPS, SCALES, ScaleId, WeekPlan, cagedRegion,
  cycleOf, drawFingerings, harmonicField, isMinorScale, keyName, localDate, nextDay, parentMajor, scale, sessionsThisWeek,
  streak, triadVoicings, STRINGS,
} from '../routine/model';
import { metronomeSet, metronomeStart, metronomeStop } from '../routine/metronome';
import { setRoutine, useRoutine } from '../routine/store';
import { C } from '../ui/theme';

const DAY_LABEL: Record<DayId, string> = { A: 'A', B: 'B', C: 'C', D: 'D', L: 'Livre' };
const SCALE_ORDER: ScaleId[] = ['maior', 'menor', 'penta-maior', 'penta-menor', 'blues', 'jonio', 'dorico', 'frigio', 'lidio', 'mixolidio', 'eolio', 'locrio'];
const CHAR_COLOR = '#F0883E';
const BLOCK_COLOR = { 1: '#E8B500', 2: '#58A6FF', 3: '#3FB950' } as const;
const STRING_GROUPS = ['1-2-3', '2-3-4', '3-4-5', '4-5-6'];
const TWO_STRINGS = ['1-2', '2-3', '3-4', '4-5', '5-6'];
const mmss = (s: number) => `${Math.floor(Math.max(0, s) / 60)}:${String(Math.floor(Math.max(0, s) % 60)).padStart(2, '0')}`;

type Session = { day: DayId; index: number; itemStart: number; start: number; done: string[]; paused: number | null };

export function RoutineScreen({ insetLeft, insetRight }: { insetLeft: number; insetRight: number }) {
  const r = useRoutine();
  const [viewDay, setViewDay] = useState<DayId>(r.today);
  const [open, setOpen] = useState<string | null>(null);
  const [sess, setSess] = useState<Session | null>(null);
  const [now, setNow] = useState(Date.now());
  const [metroFor, setMetroFor] = useState<string | null>(null);
  const day = DAYS[viewDay];

  useEffect(() => setViewDay(r.today), [r.today]);
  useEffect(() => {
    if (!sess || sess.paused) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [sess]);
  // sair da aba para o metrônomo
  useEffect(() => () => metronomeStop(), []);

  const bpmOf = (id: string) => r.bpm[id] ?? 80;
  const setBpm = (id: string, v: number) => {
    const b = Math.min(240, Math.max(40, Math.round(v)));
    setRoutine((s) => ({ ...s, bpm: { ...s.bpm, [id]: b } }));
    if (metroFor === id) metronomeSet(b);
  };
  const toggleMetro = async (id: string) => {
    if (metroFor === id) {
      metronomeStop();
      setMetroFor(null);
      return;
    }
    try {
      if (await metronomeStart(bpmOf(id))) setMetroFor(id);
      else Alert.alert('Metrônomo', 'O Android não liberou o áudio agora (ligação?).');
    } catch (e) {
      Alert.alert('Metrônomo', e instanceof Error ? e.message : String(e));
    }
  };

  // ---- sessão
  const startSession = () => {
    const t = Date.now();
    setSess({ day: viewDay, index: 0, itemStart: t, start: t, done: [], paused: null });
    setOpen(day.items[0]?.id ?? null);
    setNow(t);
  };
  const goNext = () => {
    if (!sess) return;
    const items = DAYS[sess.day].items;
    const cur = items[sess.index];
    const done = cur && !sess.done.includes(cur.id) ? [...sess.done, cur.id] : sess.done;
    if (sess.index + 1 >= items.length) return finish(done);
    const t = Date.now();
    setSess({ ...sess, index: sess.index + 1, itemStart: t, done });
    setOpen(items[sess.index + 1].id);
    if (metroFor) {
      metronomeStop();
      setMetroFor(null);
    }
  };
  const pause = () => {
    if (!sess) return;
    const t = Date.now();
    if (sess.paused) {
      const d = t - sess.paused;
      setSess({ ...sess, paused: null, start: sess.start + d, itemStart: sess.itemStart + d });
    } else setSess({ ...sess, paused: t });
  };
  const finish = (done: string[]) => {
    if (!sess) return;
    const minutes = Math.round(((sess.paused ?? Date.now()) - sess.start) / 60000);
    setRoutine((s) => ({
      ...s,
      today: nextDay(sess.day, s.plan),
      log: [...s.log, { date: localDate(Date.now()), day: sess.day, minutes, done }].slice(-400),
    }));
    setSess(null);
    metronomeStop();
    setMetroFor(null);
    Alert.alert('Sessão concluída', `${minutes} min, ${done.length} de ${DAYS[sess.day].items.length} exercícios. Próximo: dia ${DAY_LABEL[nextDay(sess.day, r.plan)]}.`);
  };
  const stopEarly = () =>
    Alert.alert('Terminar a sessão?', 'Fica registrada com o que foi feito até agora.', [
      { text: 'Continuar', style: 'cancel' },
      { text: 'Descartar', style: 'destructive', onPress: () => { setSess(null); metronomeStop(); setMetroFor(null); } },
      { text: 'Registrar', onPress: () => finish(sess?.done ?? []) },
    ]);

  const t = sess?.paused ?? now;
  const cur = sess ? DAYS[sess.day].items[sess.index] : null;
  const itemLeft = cur && sess ? cur.minutes * 60 - (t - sess.itemStart) / 1000 : 0;
  const total = sess ? (t - sess.start) / 1000 : 0;

  return (
    <View style={[styles.root, { paddingLeft: 12 + insetLeft, paddingRight: 12 + insetRight }]}>
      {/* ---------------- esquerda */}
      <ScrollView style={styles.left} contentContainerStyle={{ gap: 12, paddingBottom: 16 }}>
        <View>
          <Text style={styles.h1}>Rotina de estudo</Text>
          <Text style={styles.hint}>30 min · 3 blocos · experimental</Text>
        </View>
        <View style={styles.cycle}>
          {cycleOf(r.plan).map((d) => (
            <Pressable key={d} onPress={() => !sess && setViewDay(d)} style={[styles.dayChip, viewDay === d && styles.dayChipOn]}>
              <Text style={[styles.dayText, viewDay === d && { color: '#fff' }]}>{DAY_LABEL[d]}</Text>
              {r.today === d && <View style={styles.todayDot} />}
            </Pressable>
          ))}
        </View>
        <Stats log={r.log} />
        <PlanEditor plan={r.plan} disabled={false} />
        <View style={{ gap: 4 }}>
          <Text style={styles.label}>Para a próxima semana</Text>
          {PROGRESSION_TIPS.map((tip) => (
            <Text key={tip} style={styles.hint}>• {tip}</Text>
          ))}
        </View>
      </ScrollView>

      {/* ---------------- direita */}
      <View style={styles.right}>
        <View style={styles.sessionBar}>
          {sess && cur ? (
            <>
              <View style={{ flex: 1 }}>
                <Text style={styles.text} numberOfLines={1}>
                  {sess.index + 1}/{DAYS[sess.day].items.length} · {cur.title}
                </Text>
                <View style={styles.track}>
                  <View style={[styles.fill, { width: `${Math.min(100, (total / 1800) * 100)}%` }]} />
                </View>
              </View>
              <Text style={[styles.timer, itemLeft <= 0 && { color: C.warn }]}>{itemLeft > 0 ? mmss(itemLeft) : 'tempo!'}</Text>
              <Btn label={sess.paused ? 'Continuar' : 'Pausar'} onPress={pause} />
              <Btn label={sess.index + 1 >= DAYS[sess.day].items.length ? 'Concluir' : 'Próximo'} primary onPress={goNext} />
              <Btn label="✕" onPress={stopEarly} />
            </>
          ) : viewDay === 'L' ? (
            <>
              <Text style={[styles.text, { flex: 1 }]}>Dia livre: tocar livremente ou nem tocar.</Text>
              <Btn label="Registrar descanso" primary onPress={() => setRoutine((s) => ({ ...s, today: 'A' }))} />
            </>
          ) : (
            <>
              <View style={{ flex: 1 }}>
                <Text style={styles.h2}>Dia {viewDay} · {day.title}</Text>
                <Text style={styles.hint}>
                  {viewDay === 'D'
                    ? `${NOTE_NAMES[r.plan.key]} pentatônica · modo ${SCALES[r.plan.mode].name}`
                    : `${keyName(r.plan.key, r.plan.scale)} · posições ${r.plan.scaleShapes.join(' e ')}`}
                  {viewDay !== r.today ? ` · hoje seria o dia ${DAY_LABEL[r.today]}` : ''}
                </Text>
              </View>
              <Btn label="Começar 30 min" primary onPress={startSession} />
            </>
          )}
        </View>

        <ScrollView contentContainerStyle={{ gap: 8, paddingBottom: 24 }}>
          {day.items.map((it) => {
            const isCur = cur?.id === it.id;
            const done = sess?.done.includes(it.id) ?? false;
            const isOpen = open === it.id;
            return (
              <View key={it.id} style={[styles.card, isCur && styles.cardCur]}>
                <Pressable onPress={() => setOpen(isOpen ? null : it.id)} style={styles.cardHead}>
                  <View style={[styles.blockTag, { backgroundColor: BLOCK_COLOR[it.block] }]} />
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.text, { fontWeight: '700' }, done && { color: C.faint, textDecorationLine: 'line-through' }]}>{it.title}</Text>
                    <Text style={styles.hint}>Bloco {it.block} · {BLOCKS[it.block]}</Text>
                  </View>
                  {it.metronome && <Text style={styles.hint}>{bpmOf(it.id)} BPM</Text>}
                  <Text style={styles.minutes}>{it.minutes} min</Text>
                  <Text style={styles.chev}>{isOpen ? '▴' : '▾'}</Text>
                </Pressable>
                {isOpen && (
                  <View style={{ gap: 10, marginTop: 6 }}>
                    <Text style={styles.body}>{it.text}</Text>
                    <ToolView item={it} plan={r.plan} />
                    {it.metronome && (
                      <Metro bpm={bpmOf(it.id)} on={metroFor === it.id} onToggle={() => toggleMetro(it.id)} onBpm={(v) => setBpm(it.id, v)} />
                    )}
                  </View>
                )}
              </View>
            );
          })}
        </ScrollView>
      </View>
    </View>
  );
}

// ---------------------------------------------------------------- esquerda

function Stats({ log }: { log: { date: string; minutes: number }[] }) {
  const s = streak(log as never);
  const w = sessionsThisWeek(log as never);
  const last7 = Array.from({ length: 7 }, (_, i) => localDate(Date.now() - (6 - i) * 86400e3));
  const days = new Set(log.map((x) => x.date));
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: 'row', gap: 4 }}>
        {last7.map((d) => (
          <View key={d} style={[styles.dot7, days.has(d) && { backgroundColor: C.ok }]} />
        ))}
      </View>
      <Text style={styles.hint}>
        {s > 0 ? `${s} dia${s > 1 ? 's' : ''} seguido${s > 1 ? 's' : ''} · ` : ''}
        {w}/7 nesta semana (meta 5–6)
      </Text>
    </View>
  );
}

function PlanEditor({ plan, disabled }: { plan: WeekPlan; disabled: boolean }) {
  const set = (p: Partial<WeekPlan>) => setRoutine((s) => ({ ...s, plan: { ...s.plan, ...p } }));
  const nextShape = (x: Caged) => CAGED[(CAGED.indexOf(x) + 1) % 5];
  return (
    <View style={{ gap: 6 }}>
      <Text style={styles.label}>Plano da semana</Text>
      <Row label="Tom">
        <Mini label="◂" onPress={() => set({ key: (plan.key + 11) % 12 })} disabled={disabled} />
        <Text style={[styles.text, { minWidth: 34, textAlign: 'center', fontWeight: '700' }]}>{NOTE_NAMES[plan.key]}</Text>
        <Mini label="▸" onPress={() => set({ key: (plan.key + 1) % 12 })} disabled={disabled} />
      </Row>
      <Row label="Escala">
        <Cycler value={SCALES[plan.scale].name} onStep={(d) => set({ scale: step(SCALE_ORDER, plan.scale, d) })} disabled={disabled} />
      </Row>
      <Row label="Formas">
        {[0, 1].map((i) => (
          <Mini key={i} label={plan.scaleShapes[i]} wide onPress={() => {
            const sh = [...plan.scaleShapes] as [Caged, Caged];
            sh[i] = nextShape(sh[i]);
            set({ scaleShapes: sh });
          }} />
        ))}
      </Row>
      <Row label="Acordes">
        {[0, 1].map((i) => (
          <Mini key={i} label={plan.chordShapes[i]} wide onPress={() => {
            const sh = [...plan.chordShapes] as [Caged, Caged];
            sh[i] = nextShape(sh[i]);
            set({ chordShapes: sh });
          }} />
        ))}
      </Row>
      <Row label="Tríades">
        <Mini label={`cordas ${STRING_GROUPS[plan.stringGroup]}`} wide onPress={() => set({ stringGroup: (plan.stringGroup + 1) % 4 })} />
      </Row>
      <Row label="2 cordas">
        <Mini label={`cordas ${TWO_STRINGS[plan.twoStrings]}`} wide onPress={() => set({ twoStrings: (plan.twoStrings + 1) % 5 })} />
      </Row>
      <Row label="Dia D">
        <Mini label={plan.dayD ? 'no ciclo' : 'fora'} wide on={plan.dayD} onPress={() => set({ dayD: !plan.dayD })} />
      </Row>
      {plan.dayD && (
        <Row label="Modo">
          <Cycler value={SCALES[plan.mode].name} onStep={(d) => set({ mode: step(MODES, plan.mode, d) })} disabled={disabled} />
        </Row>
      )}
    </View>
  );
}

const step = <T,>(list: T[], v: T, d: number): T => list[(list.indexOf(v) + d + list.length) % list.length];

function Cycler({ value, onStep, disabled }: { value: string; onStep: (d: number) => void; disabled?: boolean }) {
  return (
    <>
      <Mini label="◂" onPress={() => onStep(-1)} disabled={disabled} />
      <Text style={[styles.text, { width: 94, textAlign: 'center', fontWeight: '700' }]} numberOfLines={1} adjustsFontSizeToFit>{value}</Text>
      <Mini label="▸" onPress={() => onStep(1)} disabled={disabled} />
    </>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <Text style={[styles.hint, { width: 56 }]}>{label}</Text>
      {children}
    </View>
  );
}

// ---------------------------------------------------------------- ferramentas

function ToolView({ item, plan }: { item: Item; plan: WeekPlan }) {
  switch (item.tool) {
    case 'fingering':
      return <FingeringTool />;
    case 'scale':
      return item.id === 'C3' ? <ScaleTool plan={plan} twoStrings /> : <ScaleTool plan={plan} />;
    case 'triads':
      return <TriadTool plan={plan} />;
    case 'field':
      return <FieldTool plan={plan} />;
    case 'rhythm':
      return <RhythmTool />;
    case 'penta':
      return <PentaTool plan={plan} />;
    case 'modes':
      return <ModeTool plan={plan} showVamp={item.id === 'D5'} />;
    default:
      return null;
  }
}

function FingeringTool() {
  const [f, setF] = useState(() => drawFingerings());
  return (
    <View style={[styles.row, { gap: 12 }]}>
      {f.map((s, i) => (
        <View key={i} style={styles.fingerBox}>
          <Text style={styles.hint}>sequência {i + 1}</Text>
          <Text style={styles.finger}>{s}</Text>
        </View>
      ))}
      <Btn label="↻ Sortear" onPress={() => setF(drawFingerings())} />
    </View>
  );
}

function scaleDots(key: number, sc: ScaleId, only: number[] | null): Dot[] {
  const pcs = scale(key, sc);
  const ch = SCALES[sc].char;
  const charPc = ch ? (key + ch[0]) % 12 : -1;
  const dots: Dot[] = [];
  for (let s = 0; s < 6; s++) {
    if (only && !only.includes(s)) continue;
    for (let f = 0; f <= 15; f++) {
      const pc = (STRINGS[s] + f) % 12;
      if (!pcs.includes(pc)) continue;
      const root = pc === key;
      dots.push({ s, f, root, color: pc === charPc ? CHAR_COLOR : undefined, label: root ? NOTE_NAMES[pc] : undefined });
    }
  }
  return dots;
}

function ScaleLegend({ keyPc, sc, extra }: { keyPc: number; sc: ScaleId; extra?: string }) {
  const ch = SCALES[sc].char;
  return (
    <View style={[styles.row, { flexWrap: 'wrap' }]}>
      <Text style={styles.hint}>
        {keyName(keyPc, sc)}: {scale(keyPc, sc).map((p) => NOTE_NAMES[p]).join(' ')}
        {extra ? ` · ${extra}` : ''}
      </Text>
      {ch && (
        <View style={styles.row}>
          <View style={[styles.legend, { backgroundColor: CHAR_COLOR }]} />
          <Text style={styles.hint}>{ch[1]} ({NOTE_NAMES[(keyPc + ch[0]) % 12]})</Text>
        </View>
      )}
    </View>
  );
}

function ScaleTool({ plan, twoStrings }: { plan: WeekPlan; twoStrings?: boolean }) {
  const sc = plan.scale;
  const regions = plan.scaleShapes.map((s) => ({ shape: s, r: cagedRegion(plan.key, sc, s) }));
  const only = twoStrings ? [plan.twoStrings, plan.twoStrings + 1] : null;
  const isMode = MODES.includes(sc as ModeId) && sc !== 'jonio' && sc !== 'eolio';
  const extra = twoStrings
    ? `só nas cordas ${TWO_STRINGS[plan.twoStrings]}`
    : `regiões aproximadas das formas ${plan.scaleShapes.join(' e ')}` +
      (isMode ? ` de ${NOTE_NAMES[parentMajor(plan.key, sc)]} maior (escala-mãe)` : isMinorScale(sc) ? ' (menor)' : '');
  return (
    <View style={{ gap: 4 }}>
      <Fretboard dots={scaleDots(plan.key, sc, only)} regions={twoStrings ? [] : regions.map((x) => ({ from: x.r[0], to: x.r[1], label: x.shape }))} />
      <ScaleLegend keyPc={plan.key} sc={sc} extra={extra} />
    </View>
  );
}

/** Pentatônica nos 5 desenhos (as 5 regiões CAGED), com a blues opcional. */
function PentaTool({ plan }: { plan: WeekPlan }) {
  const [sc, setSc] = useState<ScaleId>(isMinorScale(plan.scale) ? 'penta-menor' : 'penta-maior');
  const [box, setBox] = useState<number | null>(null);
  // ordem dos desenhos subindo o braço a partir da região mais grave
  const order = CAGED.map((c) => ({ c, r: cagedRegion(plan.key, sc, c) })).sort((a, b) => a.r[0] - b.r[0]);
  const shown = box == null ? [] : [{ from: order[box].r[0], to: order[box].r[1], label: `desenho ${box + 1}` }];
  return (
    <View style={{ gap: 6 }}>
      <View style={[styles.row, { flexWrap: 'wrap' }]}>
        {(['penta-menor', 'penta-maior', 'blues'] as ScaleId[]).map((x) => (
          <Mini key={x} label={SCALES[x].name} wide on={sc === x} onPress={() => setSc(x)} />
        ))}
        <Text style={styles.hint}> desenho:</Text>
        <Mini label="todos" wide on={box == null} onPress={() => setBox(null)} />
        {order.map((_, i) => (
          <Mini key={i} label={String(i + 1)} on={box === i} onPress={() => setBox(i)} />
        ))}
      </View>
      <Fretboard dots={scaleDots(plan.key, sc, null)} regions={shown} />
      <ScaleLegend keyPc={plan.key} sc={sc} extra={sc === 'penta-maior' ? `mesmos desenhos de ${NOTE_NAMES[(plan.key + 9) % 12]} pentatônica menor` : `mesmos desenhos de ${NOTE_NAMES[(plan.key + 3) % 12]} pentatônica maior`} />
    </View>
  );
}

/** Modo da semana (tônica = tom do plano): braço com a nota característica, descrição e vamp. */
function ModeTool({ plan, showVamp }: { plan: WeekPlan; showVamp: boolean }) {
  const mode = plan.mode;
  const def = SCALES[mode];
  const field = harmonicField(plan.key, mode);
  const vamp = (def.vamp ?? [0]).map((i) => field[i]);
  return (
    <View style={{ gap: 6 }}>
      <View style={[styles.row, { flexWrap: 'wrap' }]}>
        {MODES.map((m) => (
          <Mini key={m} label={SCALES[m].name} wide on={m === mode}
            onPress={() => setRoutine((s) => ({ ...s, plan: { ...s.plan, mode: m as ModeId } }))} />
        ))}
      </View>
      <Fretboard dots={scaleDots(plan.key, mode, null)} />
      <ScaleLegend keyPc={plan.key} sc={mode} extra={`notas de ${NOTE_NAMES[parentMajor(plan.key, mode)]} maior`} />
      {!!def.desc && <Text style={styles.body}>{def.desc}</Text>}
      {showVamp && (
        <View style={styles.row}>
          <Text style={styles.hint}>Vamp:</Text>
          {vamp.map((c, i) => (
            <View key={i} style={styles.chord}>
              <Text style={styles.hint}>{c.degree}</Text>
              <Text style={[styles.text, { fontWeight: '700' }]}>{c.name}</Text>
            </View>
          ))}
          <Text style={styles.hint}>(2 compassos cada, em loop)</Text>
        </View>
      )}
    </View>
  );
}

const INV_COLOR = ['#58A6FF', '#E8B500', '#3FB950'];
const INV_NAME = ['fundamental', '1ª inversão', '2ª inversão'];

function TriadTool({ plan }: { plan: WeekPlan }) {
  const field = harmonicField(plan.key, plan.scale);
  const [ci, setCi] = useState(0);
  const chord = field[Math.min(ci, 6)];
  const voicings = triadVoicings(chord, plan.stringGroup);
  const strs = [plan.stringGroup, plan.stringGroup + 1, plan.stringGroup + 2];
  const dots: Dot[] = voicings.flatMap((v) => v.frets.map((f, i) => ({ s: strs[i], f, color: INV_COLOR[v.inversion] })));
  return (
    <View style={{ gap: 6 }}>
      <View style={[styles.row, { flexWrap: 'wrap' }]}>
        {field.map((c, i) => (
          <Mini key={i} label={`${c.degree} ${c.name}`} wide on={i === ci} onPress={() => setCi(i)} />
        ))}
      </View>
      <Fretboard dots={dots} />
      <View style={[styles.row, { gap: 14 }]}>
        {INV_NAME.map((n, i) => (
          <View key={n} style={styles.row}>
            <View style={[styles.legend, { backgroundColor: INV_COLOR[i] }]} />
            <Text style={styles.hint}>{n}</Text>
          </View>
        ))}
        <Text style={styles.hint}>· cordas {STRING_GROUPS[plan.stringGroup]}</Text>
      </View>
    </View>
  );
}

function FieldTool({ plan }: { plan: WeekPlan }) {
  const field = harmonicField(plan.key, plan.scale);
  const draw = () => {
    const rest = [1, 2, 3, 4, 5].sort(() => Math.random() - 0.5).slice(0, 3);
    return [0, ...rest];
  };
  const [prog, setProg] = useState<number[]>(() => (isMinorScale(plan.scale) ? [0, 5, 2, 6] : [0, 5, 3, 4]));
  return (
    <View style={{ gap: 6 }}>
      <View style={[styles.row, { flexWrap: 'wrap' }]}>
        {field.map((c, i) => (
          <View key={i} style={styles.chord}>
            <Text style={styles.hint}>{c.degree}</Text>
            <Text style={[styles.text, { fontWeight: '700' }]}>{c.name}</Text>
          </View>
        ))}
      </View>
      <View style={styles.row}>
        <Text style={styles.hint}>Progressão:</Text>
        <Text style={[styles.text, { fontWeight: '700' }]}>{prog.map((i) => field[i].name).join('  →  ')}</Text>
        <Btn label="↻ Outra" onPress={() => setProg(draw())} />
      </View>
    </View>
  );
}

function RhythmTool() {
  const [n, setN] = useState(1);
  return (
    <View style={[styles.row, { gap: 10 }]}>
      {[1, 2, 3, 4].map((k) => (
        <Pressable key={k} onPress={() => setN(k)} style={[styles.rhythm, n === k && styles.rhythmOn]}>
          <Svg width={64} height={20}>
            {Array.from({ length: k }, (_, i) => (
              <Circle key={i} cx={k === 1 ? 32 : 8 + (i * 48) / (k - 1)} cy={10} r={i === 0 ? 5 : 3.5} fill={n === k ? '#fff' : C.muted} />
            ))}
          </Svg>
          <Text style={[styles.hint, n === k && { color: '#fff' }]}>{k} por tempo</Text>
        </Pressable>
      ))}
    </View>
  );
}

// ---------------------------------------------------------------- braço

type Dot = { s: number; f: number; root?: boolean; color?: string; label?: string };

function Fretboard({ dots, regions = [] }: { dots: Dot[]; regions?: { from: number; to: number; label: string }[] }) {
  const [w, setW] = useState(0);
  const H = 104;
  const top = 14;
  const gap = (H - top - 8) / 5;
  const nut = 22;
  const fw = w > 0 ? (w - nut - 4) / 15 : 0;
  const x = (f: number) => (f === 0 ? nut / 2 : nut + (f - 0.5) * fw);
  const y = (s: number) => top + s * gap;
  return (
    <View onLayout={(e) => setW(e.nativeEvent.layout.width)} style={{ height: H }}>
      {w > 0 && (
        <Svg width={w} height={H}>
          {regions.map((r, i) => (
            <Rect key={i} x={r.from === 0 ? 0 : nut + (r.from - 1) * fw} y={top - 10} width={(r.from === 0 ? nut : 0) + (r.to - Math.max(1, r.from) + 1) * fw}
              height={H - top + 4} rx={6} fill={i === 0 ? '#1F6FEB22' : '#3FB95022'} stroke={i === 0 ? '#1F6FEB88' : '#3FB95088'} />
          ))}
          {regions.map((r, i) => (
            <SvgText key={'l' + i} x={(r.from === 0 ? 4 : nut + (r.from - 1) * fw + 4)} y={top - 2} fontSize={9} fill={i === 0 ? C.accent : C.ok}>
              {r.label}
            </SvgText>
          ))}
          {[3, 5, 7, 9, 12, 15].map((f) => (
            <Circle key={f} cx={x(f)} cy={H - 3} r={2} fill={C.border2} />
          ))}
          <Line x1={nut} y1={top} x2={nut} y2={y(5)} stroke={C.muted} strokeWidth={3} />
          {Array.from({ length: 15 }, (_, i) => (
            <Line key={i} x1={nut + (i + 1) * fw} y1={top} x2={nut + (i + 1) * fw} y2={y(5)} stroke={C.border} strokeWidth={1} />
          ))}
          {STRINGS.map((_, s) => (
            <Line key={s} x1={nut} y1={y(s)} x2={w - 4} y2={y(s)} stroke={C.faint} strokeWidth={0.6 + s * 0.25} />
          ))}
          {dots.map((d, i) => (
            <Circle key={i} cx={x(d.f)} cy={y(d.s)} r={d.root ? 6 : 5} fill={d.color ?? (d.root ? C.accentFill : '#3A3F47')} stroke={d.root ? C.accent : 'none'} />
          ))}
          {dots.filter((d) => d.label).map((d, i) => (
            <SvgText key={'t' + i} x={x(d.f)} y={y(d.s) + 3} fontSize={7} fill="#fff" textAnchor="middle" fontWeight="bold">
              {d.label}
            </SvgText>
          ))}
        </Svg>
      )}
    </View>
  );
}

// ---------------------------------------------------------------- metrônomo e botões

function Metro({ bpm, on, onToggle, onBpm }: { bpm: number; on: boolean; onToggle: () => void; onBpm: (v: number) => void }) {
  const pulse = useBeat(on, bpm);
  return (
    <View style={[styles.row, styles.metro]}>
      <View style={[styles.beat, pulse && { backgroundColor: C.accent }]} />
      <Mini label="−5" onPress={() => onBpm(bpm - 5)} />
      <Mini label="−1" onPress={() => onBpm(bpm - 1)} />
      <Text style={styles.bpm}>{bpm}</Text>
      <Mini label="+1" onPress={() => onBpm(bpm + 1)} />
      <Btn label={on ? '■ Parar' : '▶ Metrônomo'} primary={!on} onPress={onToggle} />
      <Btn label="Saiu perfeito: +5" onPress={() => onBpm(bpm + 5)} />
    </View>
  );
}

/** Piscar visual no tempo (aproximado; o som vem do clique nativo). */
function useBeat(on: boolean, bpm: number) {
  const [b, setB] = useState(false);
  const ref = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => {
    if (!on) return setB(false);
    const ms = 60000 / bpm;
    ref.current = setInterval(() => {
      setB(true);
      setTimeout(() => setB(false), 90);
    }, ms);
    return () => {
      if (ref.current) clearInterval(ref.current);
    };
  }, [on, bpm]);
  return b;
}

function Mini({ label, onPress, disabled, wide, on }: { label: string; onPress: () => void; disabled?: boolean; wide?: boolean; on?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button"
      style={[styles.mini, wide && { paddingHorizontal: 10, width: undefined }, on && { backgroundColor: C.accentFill }, disabled && { opacity: 0.4 }]}>
      <Text style={[styles.miniText, on && { color: '#fff' }]}>{label}</Text>
    </Pressable>
  );
}

function Btn({ label, onPress, primary }: { label: string; onPress: () => void; primary?: boolean }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={[styles.btn, primary && { backgroundColor: C.accentFill }]}>
      <Text style={[styles.btnText, primary && { color: '#fff' }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, flexDirection: 'row', gap: 14, paddingTop: 8 },
  left: { width: 250, flexGrow: 0 },
  right: { flex: 1, gap: 8 },
  h1: { color: C.text, fontSize: 17, fontWeight: '700' },
  h2: { color: C.text, fontSize: 15, fontWeight: '700' },
  label: { color: C.muted, fontSize: 12, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5 },
  hint: { color: C.faint, fontSize: 12, lineHeight: 16 },
  text: { color: C.text, fontSize: 13 },
  body: { color: C.text, fontSize: 13, lineHeight: 19 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  cycle: { flexDirection: 'row', gap: 6 },
  dayChip: { height: 34, minWidth: 36, paddingHorizontal: 8, borderRadius: 8, backgroundColor: C.control, alignItems: 'center', justifyContent: 'center' },
  dayChipOn: { backgroundColor: C.accentFill },
  dayText: { color: C.text, fontSize: 14, fontWeight: '700' },
  todayDot: { position: 'absolute', top: 3, right: 3, width: 6, height: 6, borderRadius: 3, backgroundColor: C.ok },
  dot7: { width: 22, height: 8, borderRadius: 4, backgroundColor: C.track },
  sessionBar: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 10, borderRadius: 10, backgroundColor: C.panel, minHeight: 56 },
  track: { height: 4, borderRadius: 2, backgroundColor: C.track, overflow: 'hidden', marginTop: 6 },
  fill: { height: 4, backgroundColor: C.accentFill },
  timer: { color: C.accent, fontSize: 20, fontWeight: '700', fontVariant: ['tabular-nums'], minWidth: 64, textAlign: 'right' },
  card: { padding: 10, borderRadius: 10, backgroundColor: C.card },
  cardCur: { borderWidth: 1, borderColor: C.accentFill },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  blockTag: { width: 4, alignSelf: 'stretch', borderRadius: 2 },
  minutes: { color: C.muted, fontSize: 12, fontWeight: '700', minWidth: 44, textAlign: 'right' },
  chev: { color: C.faint, fontSize: 12, width: 14 },
  fingerBox: { paddingHorizontal: 14, paddingVertical: 6, borderRadius: 8, backgroundColor: C.control, alignItems: 'center' },
  finger: { color: C.text, fontSize: 22, fontWeight: '700', letterSpacing: 4, fontVariant: ['tabular-nums'] },
  chord: { width: 54, paddingVertical: 4, borderRadius: 8, backgroundColor: C.control, alignItems: 'center' },
  legend: { width: 10, height: 10, borderRadius: 5 },
  rhythm: { paddingHorizontal: 8, paddingVertical: 6, borderRadius: 8, backgroundColor: C.control, alignItems: 'center', gap: 2 },
  rhythmOn: { backgroundColor: C.accentFill },
  metro: { flexWrap: 'wrap', padding: 8, borderRadius: 8, backgroundColor: C.panel },
  beat: { width: 14, height: 14, borderRadius: 7, backgroundColor: C.ledOff },
  bpm: { color: C.accent, fontSize: 18, fontWeight: '700', minWidth: 44, textAlign: 'center', fontVariant: ['tabular-nums'] },
  mini: { height: 30, minWidth: 32, borderRadius: 7, alignItems: 'center', justifyContent: 'center', backgroundColor: C.control, paddingHorizontal: 6 },
  miniText: { color: C.text, fontSize: 12, fontWeight: '700' },
  btn: { height: 32, paddingHorizontal: 12, borderRadius: 8, justifyContent: 'center', backgroundColor: C.control },
  btnText: { color: C.text, fontSize: 12, fontWeight: '600' },
});
