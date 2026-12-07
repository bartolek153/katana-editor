/**
 * Aba "EQ e mais": EQ 1, EQ 2, NOISE SUPPRESSOR, SOLO, CONTOUR e SEND/RETURN.
 * Controles e endereços vêm do modelo do BTS (ui.json); os valores são lidos todos de uma vez
 * e relidos quando o patch muda (k.rev).
 */
import { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Reanimated from 'react-native-reanimated';
import { useKatana } from '../amp/state';
import { showValue } from '../protocol/params';
import { BLOCKS, Ctl, Key, buildModel, dials } from '../amp/eqModel';
import { Knob } from '../ui/Knob';
import { VSlider } from '../ui/VSlider';
import { enterItem, fadeIn } from '../ui/motion';
import { C, glow } from '../ui/theme';
import { draftText, parseTyped } from '../ui/valueInput';

type Katana = ReturnType<typeof useKatana>;
const SHORT: Record<string, string> = { 'PARAMETRIC EQ': 'PARAMÉTRICO' };

export function EqTab({ k, insetLeft, insetRight }: { k: Katana; insetLeft: number; insetRight: number }) {
  const M = useMemo(buildModel, []);
  const [vals, setVals] = useState<Record<number, number> | null>(null);
  const [sel, setSel] = useState<Key>('eq1');
  const [soloView, setSoloView] = useState(0);
  const [contourLast, setContourLast] = useState(1);

  useEffect(() => {
    let alive = true;
    k.actions
      .readControls(M.all)
      .then((v) => {
        if (!alive) return;
        const m: Record<number, number> = {};
        M.all.forEach((x, i) => (m[x.key] = v[i]));
        setVals(m);
        const act = m[M.contour.active.key];
        if (act) setContourLast(act);
      })
      .catch(() => alive && setVals({}));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [k.rev]);

  const get = (x: Ctl) => vals?.[x.key] ?? Math.max(x.c.min, Math.min(x.c.max, 0));
  const set = (x: Ctl, v: number) => {
    setVals((old) => ({ ...(old ?? {}), [x.key]: v }));
    k.actions.writeControl(x.c, x.addr, v);
  };
  const opt = (x: Ctl) => showValue(x.c, get(x));

  const contourOn = get(M.contour.active) > 0;
  const isOn: Record<Key, boolean> = {
    eq1: get(M.eq1.sw) === 1,
    eq2: get(M.eq2.sw) === 1,
    ns: get(M.ns.sw) === 1,
    solo: get(M.solo.sw) === 1,
    contour: contourOn,
    sendreturn: get(M.sr.sw) === 1,
  };
  const summary: Partial<Record<Key, string>> = {
    ns: `THR ${get(M.ns.knobs[0])} · REL ${get(M.ns.knobs[1])}`,
    solo: `NÍVEL ${get(M.solo.level)}`,
    contour: contourOn ? `CONTOUR ${get(M.contour.active)}` : 'desligado',
    sendreturn: `${opt(M.sr.mode)} · ${opt(M.sr.pos)}`,
  };
  const toggle = (key: Key) => {
    if (key === 'contour') {
      const a = get(M.contour.active);
      if (a) setContourLast(a);
      set(M.contour.active, a ? 0 : contourLast);
      return;
    }
    const sw = key === 'eq1' ? M.eq1.sw : key === 'eq2' ? M.eq2.sw : key === 'ns' ? M.ns.sw : key === 'solo' ? M.solo.sw : M.sr.sw;
    set(sw, get(sw) ? 0 : 1);
  };

  // painel do bloco selecionado
  type Seg = { label: string; opts: string[]; cur: number; pick: (i: number) => void };
  const segOf = (label: string, x: Ctl): Seg => {
    const o = x.c.options ?? (x.c.values ?? []).map((t, i) => [x.c.min + i, t] as [number, string]);
    const sorted = [...o].sort((a, b) => a[0] - b[0]);
    return {
      label,
      opts: sorted.map(([, t]) => SHORT[t] ?? t),
      cur: sorted.findIndex(([v]) => v === get(x)),
      pick: (i) => set(x, sorted[i][0]),
    };
  };
  let title = BLOCKS.find((b) => b.key === sel)!.label;
  let hint = '';
  let segs: Seg[] = [];
  let knobs: Ctl[] = [];
  let bands = false;
  if (sel === 'eq1' || sel === 'eq2') {
    const e = M[sel];
    const t = get(e.type);
    hint = t === 1 ? 'Equalizador gráfico de 10 bandas.' : 'Equalizador paramétrico de 4 bandas.';
    segs = [segOf('TIPO', e.type), segOf('POSIÇÃO', e.pos)];
    knobs = dials(e.pages[t] ?? []);
    bands = t === 1;
  } else if (sel === 'ns') {
    title = 'NOISE SUPPRESSOR';
    hint = 'Corta o chiado quando você para de tocar.';
    knobs = M.ns.knobs;
  } else if (sel === 'solo') {
    hint = 'Ajustes que entram quando o SOLO está ligado.';
    segs = [{ label: 'MOSTRAR', opts: ['EQ do solo', 'Delay do solo'], cur: soloView, pick: setSoloView }];
    if (soloView === 1) {
      segs.push(segOf('DELAY DO SOLO', M.solo.dlySw));
      knobs = M.solo.dly;
    } else knobs = [M.solo.level, ...M.solo.eq];
  } else if (sel === 'contour') {
    const a = get(M.contour.active);
    const slot = a || contourLast;
    hint = a ? 'Três curvas de contorno; escolha a ativa.' : `Desligado. Os knobs mostram o CONTOUR ${slot}.`;
    segs = [
      {
        ...segOf('ATIVO', M.contour.active),
        pick: (i) => {
          if (i) setContourLast(i);
          set(M.contour.active, i);
        },
      },
    ];
    knobs = M.contour.slots[slot - 1];
  } else {
    hint = 'Loop para pedais externos.';
    segs = [segOf('POSIÇÃO', M.sr.pos), segOf('MODO', M.sr.mode)];
    knobs = M.sr.knobs;
  }

  const valueProps = (x: Ctl) => {
    const v = get(x);
    const named = !!(x.c.values?.length || x.c.options?.length);
    return {
      label: x.c.label,
      value: v,
      min: x.c.min,
      max: x.c.max,
      text: vals ? showValue(x.c, v) : '…',
      numeric: !named,
      draft: () => draftText(x.c, v),
      parse: (txt: string) => parseTyped(x.c, txt),
      onChange: (nv: number) => set(x, nv),
    };
  };

  return (
    <View style={{ flex: 1 }}>
      <View style={[styles.band, { paddingLeft: 16 + insetLeft, paddingRight: 16 + insetRight }]}>
        {BLOCKS.map((b, i) => {
          const on = isOn[b.key];
          return (
            <Reanimated.View key={b.key} entering={enterItem(i)} style={styles.block}>
              <Pressable
                onPress={() => setSel(b.key)}
                style={[styles.card, sel === b.key && { boxShadow: glow(C.accent) }]}
                accessibilityLabel={`Ajustar ${b.label}`}
                accessibilityState={{ selected: sel === b.key }}
              >
                <Text style={styles.cardTitle}>{b.label}</Text>
                {summary[b.key] != null && (
                  <Text style={styles.cardSub} numberOfLines={1}>
                    {summary[b.key]}
                  </Text>
                )}
              </Pressable>
              <Pressable onPress={() => toggle(b.key)} style={styles.ledBtn} accessibilityLabel={`Ligar ou desligar ${b.label}`} accessibilityState={{ checked: on }}>
                <Reanimated.View
                  style={[
                    styles.led,
                    { backgroundColor: on ? C.accent : C.ledOff, boxShadow: on ? `0 0 8px ${C.accent}` : '0 0 0px transparent' },
                    { transitionProperty: ['backgroundColor', 'boxShadow'], transitionDuration: 180 },
                  ]}
                />
                <Text style={styles.ledText}>{on ? 'ON' : 'OFF'}</Text>
              </Pressable>
            </Reanimated.View>
          );
        })}
      </View>

      <View style={styles.panel}>
        <View style={styles.left}>
          <Text style={styles.title}>{title}</Text>
          <Text style={styles.hint}>{hint}</Text>
          {segs.map((g) => (
            <View key={g.label} style={{ gap: 3 }}>
              <Text style={styles.segLabel}>{g.label}</Text>
              <View style={styles.seg}>
                {g.opts.map((o, i) => (
                  <Pressable
                    key={o}
                    onPress={() => g.pick(i)}
                    style={[styles.segBtn, i === g.cur && styles.segOn]}
                    accessibilityState={{ selected: i === g.cur }}
                  >
                    <Text style={[styles.segText, i === g.cur && { color: '#FFFFFF' }]} numberOfLines={1}>
                      {o}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>
          ))}
        </View>
        <Reanimated.View key={`${sel}:${bands}:${soloView}`} entering={fadeIn} style={{ flex: 1 }}>
          <ScrollView contentContainerStyle={bands ? styles.bands : styles.knobs} showsVerticalScrollIndicator={false}>
            {knobs.map((x) =>
              bands ? <VSlider key={x.c.id} {...valueProps(x)} label={x.c.label.replace('Hz', '')} /> : <Knob key={x.c.id} compact {...valueProps(x)} />,
            )}
          </ScrollView>
        </Reanimated.View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  band: { height: 124, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 12, paddingVertical: 10, backgroundColor: C.band },
  block: { width: 116, gap: 6 },
  card: { height: 54, paddingHorizontal: 10, borderRadius: 10, backgroundColor: C.card, justifyContent: 'center', gap: 2 },
  cardTitle: { fontSize: 14, fontWeight: '700', color: C.text },
  cardSub: { fontSize: 10, color: C.muted },
  ledBtn: { height: 44, borderRadius: 8, backgroundColor: C.control, borderWidth: 1, borderColor: C.border, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  led: { width: 10, height: 10, borderRadius: 5 },
  ledText: { fontSize: 12, fontWeight: '600', color: C.text },

  panel: { flex: 1, flexDirection: 'row', gap: 20, paddingHorizontal: 16, paddingVertical: 10, backgroundColor: C.panel, borderTopWidth: 1, borderTopColor: '#2A2D33' },
  left: { width: 210, gap: 6 },
  title: { fontSize: 16, fontWeight: '700', color: C.text },
  hint: { fontSize: 11, lineHeight: 15, color: C.muted },
  segLabel: { fontSize: 10, fontWeight: '600', letterSpacing: 0.4, color: C.muted },
  seg: { flexDirection: 'row', gap: 2, padding: 2, borderRadius: 10, backgroundColor: C.control },
  segBtn: { flex: 1, height: 40, paddingHorizontal: 4, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  segOn: { backgroundColor: C.accentFill },
  segText: { fontSize: 11, fontWeight: '600', color: C.text },
  knobs: { flexDirection: 'row', flexWrap: 'wrap', alignContent: 'flex-start', columnGap: 6, rowGap: 4 },
  bands: { flexDirection: 'row', gap: 4, alignItems: 'flex-end' },
});
