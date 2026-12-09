import { ComponentRef, RefObject, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Animated, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Reanimated from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';
import { dropIn, dropOut, enterItem, fadeIn, reorder, sheetIn, sheetOut, tabIn } from '../ui/motion';
import { EqTab } from './EqTab';
import { PresetsTab } from './PresetsTab';
import { TabIcon } from '../ui/TabIcon';
import { RoutineScreen } from './RoutineScreen';
import { StudioScreen } from './StudioScreen';
import { SettingsButton } from './SettingsScreen';
import { TunerButton } from './TunerButton';
import { usePref } from '../prefs/store';
import { usePresets } from '../amp/presetStore';
import { BlurTargetView, BlurView } from 'expo-blur';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { PedalKey, SECTION_LABEL, CHAIN_BLOCK, FxKey, typeOf, typesOf } from '../amp/effects';
import { PanelState, useKatana } from '../amp/state';
import { AMP, AMP_KNOBS, AMP_TYPES, CHANNELS, COLORS, WRITABLE_PATCHES, channelLabel } from '../protocol/katana';
import { ChannelPicker, confirmWrite } from './ChannelPicker';
import { Control, UI, controlAddr, pageControls, section, showValue } from '../protocol/params';
import { Addr } from '../protocol/sysex';
import { Knob } from '../ui/Knob';
import { AMP_ACCENTS, AmpIcon, PedalIcon } from '../ui/PedalIcon';
import { C, glow } from '../ui/theme';
import { draftText, parseTyped } from '../ui/valueInput';

type Katana = ReturnType<typeof useKatana>;
type Block = PedalKey | 'amp';
export type Tab = 'pedais' | 'mais' | 'presets' | 'gravar' | 'rotina';
const TABS: { id: Tab; label: string; ready: boolean }[] = [
  { id: 'pedais', label: 'Pedais', ready: true },
  { id: 'mais', label: 'EQ e mais', ready: true },
  { id: 'presets', label: 'Presets', ready: true },
  { id: 'gravar', label: 'Studio', ready: true }, // provisório: testes da gravação
  { id: 'rotina', label: 'Rotina de estudo', ready: true }, // experimental
];

export function PedalsScreen({ k }: { k: Katana }) {
  const { panel } = k;
  const [sel, setSel] = useState<Block>('booster');
  const [picker, setPicker] = useState(false);
  const [chanOpen, setChanOpen] = useState(false);
  const [savePick, setSavePick] = useState(false); // PANEL: escolher em que canal gravar
  const [saving, setSaving] = useState(false);
  const [realNames, setRealNames] = usePref('realNames'); // preferência guardada (Configurações)
  const [tab, setTab] = useState<Tab>('pedais');
  const [tabDir, setTabDir] = useState(1);
  const presets = usePresets();
  // trocou de canal ou reverteu (sem alterações): o selo "NO AMP" do preset carregado deixa de valer
  const patchNow = panel?.patch;
  useEffect(() => {
    if (!k.dirty) presets.setActiveId(null);
  }, [patchNow, k.dirty]); // eslint-disable-line react-hooks/exhaustive-deps
  const goTab = (t: Tab) => {
    if (t === tab) return;
    const order = TABS.map((x) => x.id);
    setTabDir(order.indexOf(t) > order.indexOf(tab) ? 1 : -1);
    setTab(t);
    setPicker(false);
    setChanOpen(false);
  };
  // No Android o blur só funciona sobre o conteúdo de um BlurTargetView (ref passada ao BlurView).
  const blurTarget = useRef<ComponentRef<typeof View>>(null);
  // Câmera no meio da borda lateral (paisagem): só a faixa do meio (pedalboard) e o seletor desviam dela.
  const insets = useSafeAreaInsets();

  if (!panel) {
    return (
      <View style={[styles.root, styles.centered]}>
        <Text style={styles.muted}>{k.status === 'error' ? `Erro: ${k.error}` : 'Conectando ao amp…'}</Text>
      </View>
    );
  }

  const chain = (UI.chain_orders[panel.chain] ?? UI.chain_orders[3])
    .map((n) => CHAIN_BLOCK[n])
    .filter((b): b is Block => !!b);

  /** Grava o som atual no canal (com confirmação). Do PANEL, primeiro escolhe o canal. */
  const saveTo = async (patch: number) => {
    setSavePick(false);
    if (saving || !(await confirmWrite(patch, k.names[patch], 'O som atual'))) return;
    setSaving(true);
    try {
      const r = await k.actions.savePatch(patch);
      if (!r.verified) {
        Alert.alert('Gravado, mas a conferência falhou', `O amp confirmou, mas relendo ${channelLabel(patch)} o nome ou o AMP não bateram com o som atual. Confira no amp.`);
      }
    } catch (e) {
      Alert.alert('Não deu para gravar', e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };
  const save = () => {
    setChanOpen(false);
    setPicker(false);
    if (WRITABLE_PATCHES.includes(panel.patch)) saveTo(panel.patch);
    else setSavePick(true);
  };

  const open = (b: Block) => {
    if (b === sel) setPicker(true);
    else {
      setSel(b);
      setPicker(false);
    }
    setChanOpen(false);
  };

  return (
    <View style={styles.root}>
      <BlurTargetView ref={blurTarget} style={{ flex: 1, backgroundColor: C.bg }}>
      <TopBar k={k} tab={tab} goTab={goTab} chanOpen={chanOpen} setChanOpen={(v) => { setChanOpen(v); setPicker(false); }} onSave={save} saving={saving} />
      {tab === 'mais' ? (
        <Reanimated.View key="mais" entering={tabIn(tabDir)} style={{ flex: 1 }}>
          <EqTab k={k} insetLeft={insets.left} insetRight={insets.right} />
        </Reanimated.View>
      ) : tab === 'presets' ? (
        <Reanimated.View key="presets" entering={tabIn(tabDir)} style={{ flex: 1 }}>
          <PresetsTab k={k} pr={presets} insetLeft={insets.left} insetRight={insets.right} />
        </Reanimated.View>
      ) : tab === 'rotina' ? (
        <Reanimated.View key="rotina" entering={tabIn(tabDir)} style={{ flex: 1 }}>
          <RoutineScreen insetLeft={insets.left} insetRight={insets.right} />
        </Reanimated.View>
      ) : tab === 'gravar' ? (
        <Reanimated.View key="gravar" entering={tabIn(tabDir)} style={{ flex: 1 }}>
          <StudioScreen
            amp={k.kind === 'usb' && k.status === 'ready' ? { readCurrent: () => k.actions.readCurrent(), loadDump: (d) => k.actions.loadDump(d) } : null}
            insetLeft={insets.left}
            insetRight={insets.right}
          />
        </Reanimated.View>
      ) : (
      <Reanimated.View key="pedais" entering={tabIn(tabDir)} style={{ flex: 1 }}>
      <View style={[styles.board, { paddingLeft: 16 + insets.left, paddingRight: 16 + insets.right }]}>
        {chain.map((b, i) => (
          <Reanimated.View key={b} entering={enterItem(i)} layout={reorder}>
            {b === 'amp' ? (
              <AmpBlock panel={panel} selected={sel === 'amp'} onOpen={() => open('amp')} onToggle={k.actions.toggleAmpVariation} />
            ) : (
              <PedalBlock k={k} block={b} selected={sel === b} onOpen={() => open(b)} />
            )}
          </Reanimated.View>
        ))}
      </View>
      <EditPanel k={k} block={sel} onPick={() => { setPicker(true); setChanOpen(false); }} />
      </Reanimated.View>
      )}
      </BlurTargetView>
      {picker && tab === 'pedais' && (
        <TypePicker k={k} block={sel} blurTarget={blurTarget} realNames={realNames} setRealNames={setRealNames} onClose={() => setPicker(false)} />
      )}
      {chanOpen && <ChannelMenu k={k} onClose={() => setChanOpen(false)} />}
      {savePick && (
        <ChannelPicker
          title="Gravar o som atual em qual canal?"
          subtitle="O PANEL segue os knobs do amp; escolha um canal para guardar este som."
          names={k.names}
          onPick={saveTo}
          onClose={() => setSavePick(false)}
        />
      )}
    </View>
  );
}

function TopBar({ k, tab, goTab, chanOpen, setChanOpen, onSave, saving }: { k: Katana; tab: Tab; goTab: (t: Tab) => void; chanOpen: boolean; setChanOpen: (v: boolean) => void; onSave: () => void; saving: boolean }) {
  const p = k.panel!;
  const ch = CHANNELS.find((c) => c.patch === p.patch);
  // Do PANEL dá para gravar o som num canal mesmo sem alterações; num canal, só se houver o que salvar.
  const canSave = !saving && (k.dirty || !WRITABLE_PATCHES.includes(p.patch));
  // Reverter = selecionar de novo o canal atual: o amp recarrega o que está gravado e descarta as edições.
  // O BTS não tem comando próprio para isso (clicar no patch atual na lista manda o mesmo PATCH_SELECT).
  const revert = () =>
    Alert.alert('Descartar alterações?', `O som volta a ser o que está gravado em ${ch?.label ?? 'este canal'}.`, [
      { text: 'Cancelar', style: 'cancel' },
      { text: 'Reverter', style: 'destructive', onPress: () => k.actions.selectPatch(p.patch) },
    ]);
  return (
    <View style={styles.top}>
      <Pressable onPress={() => setChanOpen(!chanOpen)} style={styles.chanBtn} accessibilityLabel="Escolher canal">
        <Text style={styles.chanLabel}>{ch?.label ?? `PATCH ${p.patch}`}</Text>
        <Text style={styles.chanName} numberOfLines={1}>{p.name}</Text>
        <Text style={styles.chevron}>▾</Text>
        {k.dirty && <View style={styles.dirtyDot} accessibilityLabel="editado, ainda não salvo" />}
      </Pressable>
      <View style={styles.tabs}>
        {TABS.map((t) => (
          <Pressable
            key={t.id}
            onPress={() => t.ready && goTab(t.id)}
            disabled={!t.ready}
            style={[styles.tab, tab === t.id && styles.tabOn]}
            accessibilityRole="tab"
            accessibilityLabel={t.label}
            accessibilityState={{ selected: tab === t.id, disabled: !t.ready }}
          >
            <TabIcon name={t.id} color={tab === t.id ? '#FFFFFF' : t.ready ? C.muted : C.faint} />
          </Pressable>
        ))}
      </View>
      <SettingsButton k={k} />
      <TunerButton />
      <View style={{ flex: 1 }} />
      <View style={styles.conn}>
        <View style={[styles.connDot, { backgroundColor: k.link === 'reconnecting' ? C.warn : k.kind === 'usb' ? C.ok : C.warn }]} />
        <Text style={styles.connText}>{k.link === 'reconnecting' ? 'RECONECTANDO' : k.kind === 'usb' ? 'USB' : 'DESCONECTADO'}</Text>
      </View>
      <Pressable
        onPress={revert}
        disabled={!k.dirty || saving}
        style={[styles.iconBtn, (!k.dirty || saving) && { opacity: 0.35 }]}
        accessibilityLabel="Reverter alterações"
        accessibilityState={{ disabled: !k.dirty || saving }}
      >
        <Svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke={C.text} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
          <Path d="M9 14L4 9l5-5" />
          <Path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
        </Svg>
      </Pressable>
      <Pressable
        onPress={onSave}
        disabled={!canSave}
        style={[styles.iconBtn, (k.dirty || saving) && styles.saveOn, !canSave && !saving && { opacity: 0.35 }]}
        accessibilityLabel={saving ? 'Gravando no canal' : k.dirty || !WRITABLE_PATCHES.includes(p.patch) ? 'Salvar no canal' : 'Salvo'}
        accessibilityState={{ disabled: !canSave, busy: saving }}
      >
        {saving ? <ActivityIndicator color="#FFFFFF" /> : <FloppyIcon color={k.dirty ? '#FFFFFF' : C.text} />}
      </Pressable>
    </View>
  );
}

function FloppyIcon({ color }: { color: string }) {
  return (
    <Svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <Path d="M5 3h11l5 5v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" />
      <Path d="M7 3v5h8V3" />
      <Path d="M7 21v-7h10v7" />
    </Svg>
  );
}

function LedButton({ on, color, label, onPress, width = 64, a11y }: { on: boolean; color: string; label: string; onPress: () => void; width?: number; a11y: string }) {
  return (
    <Pressable onPress={onPress} style={[styles.ledBtn, { width }]} accessibilityLabel={a11y} accessibilityState={{ checked: on }}>
      <Reanimated.View
        style={[
          styles.led,
          { backgroundColor: on ? color : C.ledOff, boxShadow: on ? `0 0 8px ${color}` : '0 0 0px transparent' },
          { transitionProperty: ['backgroundColor', 'boxShadow'], transitionDuration: 180 },
        ]}
      />
      <Text style={styles.ledText}>{label}</Text>
    </Pressable>
  );
}

function pedalType(p: PanelState, b: PedalKey) {
  if (b === 'pedalfx') return typeOf(b, p.pedalfx.type);
  const f = p.fx[b];
  return typeOf(b, f.types[f.color]);
}

/** Nome mostrado de um tipo de efeito: o pedal real de referência (preferência "Pedal real"), se houver. */
function shownName(t: { name: string; ref?: string | null }, realNames: boolean): string {
  return realNames && t.ref ? t.ref : t.name;
}

function PedalBlock({ k, block, selected, onOpen }: { k: Katana; block: PedalKey; selected: boolean; onOpen: () => void }) {
  const p = k.panel!;
  const t = pedalType(p, block);
  const [realNames] = usePref('realNames');
  const on = block === 'pedalfx' ? p.pedalfx.on : p.fx[block].on;
  const led = block === 'pedalfx' ? C.accent : COLORS[p.fx[block].color].hex;
  return (
    <View style={styles.pedal}>
      <Pressable
        onPress={onOpen}
        style={[styles.pedalIcon, selected && t && { boxShadow: glow(t.color) }]}
        accessibilityLabel={`Ajustar ${SECTION_LABEL[block]}`}
      >
        <PedalIcon type={t} height={67} />
      </Pressable>
      <Text style={styles.pedalLabel}>{SECTION_LABEL[block]}</Text>
      <Text style={styles.pedalType} numberOfLines={1}>{t ? shownName(t, realNames) : '—'}</Text>
      <LedButton
        on={on}
        color={led}
        label={on ? 'ON' : 'OFF'}
        a11y={`Ligar ou desligar ${SECTION_LABEL[block]}`}
        onPress={() => (block === 'pedalfx' ? k.actions.togglePedalFx() : k.actions.toggleFx(block))}
      />
    </View>
  );
}

function AmpBlock({ panel, selected, onOpen, onToggle }: { panel: PanelState; selected: boolean; onOpen: () => void; onToggle: () => void }) {
  const type = panel.amp[AMP.type];
  const varOn = panel.amp[AMP.variation] === 1;
  return (
    <View style={[styles.pedal, { width: 128 }]}>
      <Pressable
        onPress={onOpen}
        style={[styles.ampBox, selected && { boxShadow: glow(AMP_ACCENTS[type] ?? C.accent) }]}
        accessibilityLabel="Ajustar o amp"
      >
        <Text style={styles.ampTag}>AMP</Text>
        <Text style={styles.ampType}>{AMP_TYPES[type] ?? type}</Text>
        <Text style={styles.ampSum}>GAIN {panel.amp[AMP.gain]} · VOL {panel.amp[AMP.volume]}</Text>
      </Pressable>
      <Text style={styles.pedalLabel}>AMP</Text>
      <Text style={styles.pedalType}>sempre ligado</Text>
      <LedButton on={varOn} color={C.accent} label={varOn ? 'VAR ON' : 'VAR OFF'} width={96} a11y="Variação do amp" onPress={onToggle} />
    </View>
  );
}

/** Controles do bloco selecionado: endereço e controle do BTS (ou os knobs do AMP). */
type BlockCtls = { ctls: { c: Control; addr: Addr }[]; key: string; ids: string };

/** Knobs de um pedal numa cor v com o tipo t (página do BTS), com os endereços já resolvidos. */
function ctlsFor(block: PedalKey, v: number, t: number): BlockCtls {
  const sec = section(block);
  const ctls = pageControls(sec, t)
    .filter((c) => c.kind === 'dial')
    .map((c) => ({ c, addr: controlAddr(c, sec, v) as Addr }));
  return { ctls, key: `${block}:${v}:${t}`, ids: ctls.map((x) => x.c.id).join() };
}

function useBlockControls(k: Katana, block: Block) {
  const p = k.panel!;
  return useMemo(() => {
    if (block === 'amp') return null;
    const v = block === 'pedalfx' ? 0 : p.fx[block].color;
    const t = block === 'pedalfx' ? p.pedalfx.type : p.fx[block].types[v];
    return ctlsFor(block, v, t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [block, block === 'amp' ? 0 : block === 'pedalfx' ? p.pedalfx.type : `${p.fx[block].color}:${p.fx[block].types.join()}`]);
}

function EditPanel({ k, block, onPick }: { k: Katana; block: Block; onPick: () => void }) {
  const p = k.panel!;
  const bc = useBlockControls(k, block);
  const [vals, setVals] = useState<number[] | null>(null);
  // Valores já lidos, por pedal:cor:tipo. Trocar de cor mostra na hora o que está aqui (sem piscar);
  // as três cores do pedal selecionado são lidas juntas. Limpo quando o patch é relido (k.rev).
  const cache = useRef(new Map<string, number[]>());
  const shownIds = useRef('');
  const cacheRev = useRef(k.rev);

  useEffect(() => {
    if (!bc) return;
    let alive = true;
    if (cacheRev.current !== k.rev) {
      cache.current.clear();
      cacheRev.current = k.rev;
    }
    const hit = cache.current.get(bc.key);
    if (hit) setVals(hit);
    else if (shownIds.current !== bc.ids) setVals(null); // knobs diferentes: não mostra valores de outro tipo
    shownIds.current = bc.ids;

    const load = async (b: BlockCtls, show: boolean) => {
      if (cache.current.has(b.key) && !show) return;
      try {
        const v = await k.actions.readControls(b.ctls);
        cache.current.set(b.key, v);
        if (alive && show) setVals(v);
      } catch {
        if (alive && show) setVals((old) => old ?? b.ctls.map(() => 0));
      }
    };
    (async () => {
      if (!hit) await load(bc, true);
      if (block !== 'amp' && block !== 'pedalfx') {
        const f = p.fx[block];
        for (let v = 0; v < 3; v++) if (v !== f.color) await load(ctlsFor(block, v, f.types[v]), false);
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bc?.key, k.rev]);

  const isFx = block !== 'amp' && block !== 'pedalfx';
  const t = block === 'amp' ? undefined : pedalType(p, block);
  const title = SECTION_LABEL[block];
  const [realNames] = usePref('realNames');
  const typeName = block === 'amp' ? AMP_TYPES[p.amp[AMP.type]] : t ? shownName(t, realNames) : '—';
  // a outra forma do nome vai embaixo: com "Pedal real", o nome do Katana; senão, o pedal de referência
  const sub =
    block === 'amp' ? 'tipo de amplificador' : !t?.ref ? 'efeito BOSS' : realNames ? `no Katana: ${t.name}` : `≈ ${t.ref}`;

  const knob = (c: Control, addr: Addr, i: number) => {
    const v = vals?.[i] ?? c.min;
    const named = !!(c.values?.length || c.options?.length);
    return (
      <Knob
        key={c.id}
        label={c.label}
        value={v}
        min={c.min}
        max={c.max}
        text={vals ? showValue(c, v) : '…'}
        numeric={!named}
        draft={() => draftText(c, v)}
        parse={(txt) => parseTyped(c, txt)}
        onChange={(nv) => {
          setVals((old) => {
            const next = old ? old.map((x, j) => (j === i ? nv : x)) : old;
            if (next && bc) cache.current.set(bc.key, next);
            return next;
          });
          k.actions.writeControl(c, addr, nv);
        }}
      />
    );
  };

  return (
    <View style={styles.editPanel}>
      <View style={styles.editLeft}>
        <Text style={styles.editTitle}>{title}</Text>
        <Pressable onPress={onPick} style={styles.typeBtn} accessibilityLabel={`Trocar tipo do ${title}`}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={styles.typeName} numberOfLines={1}>{typeName}</Text>
            <Text style={styles.typeRef} numberOfLines={1}>{sub}</Text>
          </View>
          <Text style={styles.muted}>trocar ›</Text>
        </Pressable>
      </View>
      <Reanimated.View key={block} entering={fadeIn} style={{ flex: 1 }}>
      <ScrollIndicated>
        {block === 'amp'
          ? AMP_KNOBS.map(([key, label]) => {
              const v = p.amp[AMP[key]];
              const c = { min: 0, max: 100, values: undefined, options: undefined, fmt: undefined } as unknown as Control;
              return (
                <Knob
                  key={key}
                  label={label}
                  value={v}
                  min={0}
                  max={100}
                  text={String(v)}
                  draft={() => String(v)}
                  parse={(txt) => parseTyped(c, txt)}
                  onChange={(nv) => k.actions.setAmp(AMP[key], nv)}
                />
              );
            })
          : bc?.ctls.map(({ c, addr }, i) => knob(c, addr, i))}
      </ScrollIndicated>
      </Reanimated.View>
      {isFx && (
        <View style={styles.colors} accessibilityLabel="Cor ativa">
          {COLORS.map((c, i) => {
            const on = p.fx[block as FxKey].color === i;
            return (
              <Pressable
                key={c.name}
                onPress={() => k.actions.setColor(block as FxKey, i)}
                accessibilityLabel={`Variação ${c.name}`}
                accessibilityState={{ selected: on }}
                style={[styles.chip, { backgroundColor: c.hex, boxShadow: on ? `0 0 0 2px ${c.hex}, 0 0 18px 4px ${c.hex}B3` : undefined }]}
              >
                <Text style={[styles.chipText, { color: c.fg }]}>{c.letter}</Text>
              </Pressable>
            );
          })}
        </View>
      )}
    </View>
  );
}

/** Fileira horizontal com barra de rolagem sempre visível (só quando há conteúdo fora da tela). */
function ScrollIndicated({ children }: { children: React.ReactNode }) {
  const x = useRef(new Animated.Value(0)).current;
  const [viewW, setViewW] = useState(0);
  const [contentW, setContentW] = useState(0);
  const overflow = contentW > viewW + 1 && viewW > 0;
  const trackW = viewW;
  const thumbW = overflow ? Math.max(28, (trackW * viewW) / contentW) : 0;
  const maxX = Math.max(1, contentW - viewW);
  const translateX = x.interpolate({ inputRange: [0, maxX], outputRange: [0, trackW - thumbW], extrapolate: 'clamp' });
  return (
    <View style={{ flex: 1 }}>
      <Animated.ScrollView
        horizontal
        style={{ flex: 1 }}
        contentContainerStyle={styles.knobs}
        showsHorizontalScrollIndicator={false}
        onLayout={(e) => setViewW(e.nativeEvent.layout.width)}
        onContentSizeChange={(w) => setContentW(w)}
        scrollEventThrottle={16}
        onScroll={Animated.event([{ nativeEvent: { contentOffset: { x } } }], { useNativeDriver: true })}
      >
        {children}
      </Animated.ScrollView>
      {overflow && (
        <View style={styles.scrollTrack} pointerEvents="none">
          <Animated.View style={[styles.scrollThumb, { width: thumbW, transform: [{ translateX }] }]} />
        </View>
      )}
    </View>
  );
}

function TypePicker({ k, block, blurTarget, realNames, setRealNames, onClose }: { k: Katana; block: Block; blurTarget: RefObject<ComponentRef<typeof View> | null>; realNames: boolean; setRealNames: (v: boolean) => void; onClose: () => void }) {
  const p = k.panel!;
  const isAmp = block === 'amp';
  const list = isAmp ? [] : typesOf(block);
  const cur = isAmp ? p.amp[AMP.type] : block === 'pedalfx' ? p.pedalfx.type : p.fx[block].types[p.fx[block].color];
  const insets = useSafeAreaInsets();
  const colorName = !isAmp && block !== 'pedalfx' ? ` — cor ${COLORS[p.fx[block].color].name}` : '';
  const pick = (v: number) => {
    if (isAmp) k.actions.setAmpType(v);
    else k.actions.setType(block, v);
    onClose();
  };
  return (
    <Reanimated.View entering={sheetIn} exiting={sheetOut} style={[styles.sheetWrap, { paddingLeft: 16 + insets.left, paddingRight: 16 + insets.right }]}>
      <BlurView
        blurTarget={blurTarget}
        blurMethod="dimezisBlurView"
        intensity={70}
        tint="dark"
        style={StyleSheet.absoluteFill}
      />
      <View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(20,21,24,0.35)' }]} />
      <View style={styles.sheetHead}>
        <Text style={styles.editTitle}>Tipo do {SECTION_LABEL[block]}{colorName}</Text>
        <Text style={styles.muted}>{isAmp ? AMP_TYPES.length : list.length} opções</Text>
        <View style={{ flex: 1 }} />
        {!isAmp && (
          <View style={styles.seg}>
            {([['Nome do Katana', false], ['Pedal real', true]] as const).map(([label, v]) => (
              <Pressable key={label} onPress={() => setRealNames(v)} style={[styles.segBtn, realNames === v && styles.segOn]} accessibilityState={{ selected: realNames === v }}>
                <Text style={[styles.segText, realNames === v && { color: '#FFFFFF' }]}>{label}</Text>
              </Pressable>
            ))}
          </View>
        )}
        <Pressable onPress={onClose} style={styles.closeBtn} accessibilityLabel="Fechar">
          <Text style={styles.closeText}>✕</Text>
        </Pressable>
      </View>
      <ScrollView style={styles.gridScroll} contentContainerStyle={styles.grid}>
        {isAmp
          ? AMP_TYPES.map((name, v) => (
              <Reanimated.View key={name} entering={enterItem(v, 12)}>
              <Pressable onPress={() => pick(v)} style={[styles.item, v === cur && { boxShadow: glow(AMP_ACCENTS[v]) }]}>
                <AmpIcon accent={AMP_ACCENTS[v]} size={44} />
                <Text style={styles.itemText}>{name}</Text>
              </Pressable>
              </Reanimated.View>
            ))
          : list.map((t, i) => (
              <Reanimated.View key={t.value} entering={enterItem(i, 12)}>
              <Pressable onPress={() => pick(t.value)} style={[styles.item, t.value === cur && { boxShadow: glow(t.color) }]}>
                <PedalIcon type={t} height={44} />
                <Text style={[styles.itemText, realNames && !t.ref && { color: C.muted }]} numberOfLines={3}>
                  {realNames && t.ref ? t.ref : t.name}
                </Text>
              </Pressable>
              </Reanimated.View>
            ))}
      </ScrollView>
    </Reanimated.View>
  );
}

function ChannelMenu({ k, onClose }: { k: Katana; onClose: () => void }) {
  const p = k.panel!;
  return (
    <>
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Fechar lista de canais" />
      <Reanimated.View entering={dropIn} exiting={dropOut} style={styles.chanMenu}>
        {CHANNELS.map((c) => (
          <Pressable
            key={c.patch}
            onPress={() => {
              onClose();
              if (c.patch !== p.patch) k.actions.selectPatch(c.patch);
            }}
            style={[styles.chanItem, c.patch === p.patch && { backgroundColor: C.track }]}
          >
            <Text style={[styles.chanLabel, { width: 56 }]}>{c.label}</Text>
            <Text style={styles.chanItemName}>{k.names[c.patch] ?? '…'}</Text>
          </Pressable>
        ))}
      </Reanimated.View>
    </>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg },
  centered: { alignItems: 'center', justifyContent: 'center' },
  muted: { fontSize: 11, color: C.muted },

  top: { height: 52, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, borderBottomWidth: 1, borderBottomColor: C.line },
  chanBtn: { height: 44, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, borderRadius: 10, backgroundColor: C.panel, borderWidth: 1, borderColor: C.line2 },
  chanLabel: { fontSize: 12, fontWeight: '600', color: C.accent },
  chanName: { fontSize: 16, fontWeight: '700', color: C.text, maxWidth: 110 },
  chevron: { fontSize: 12, color: C.muted },
  dirtyDot: { position: 'absolute', top: -4, right: -4, width: 12, height: 12, borderRadius: 6, backgroundColor: C.accent, borderWidth: 2, borderColor: C.bg },
  tabs: { flexDirection: 'row', gap: 2, padding: 3, borderRadius: 12, backgroundColor: '#1B1C20', borderWidth: 1, borderColor: C.line },
  tab: { height: 38, width: 54, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  tabOn: { backgroundColor: C.track },
  tabText: { fontSize: 13, fontWeight: '600', color: C.muted },
  tabTextOn: { color: '#FFFFFF' },
  tabTextSoon: { color: C.faint },
  conn: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  connDot: { width: 8, height: 8, borderRadius: 4 },
  connText: { fontSize: 12, color: C.muted },
  iconBtn: { width: 44, height: 44, borderRadius: 10, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: C.border2 },
  // minWidth: cabe "Gravando…" sem deslocar o topo
  saveOn: { backgroundColor: C.accentFill, borderColor: C.accentFill },

  board: { flex: 1, flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 10, backgroundColor: C.band },
  pedal: { width: 80, alignItems: 'center', gap: 6 },
  pedalIcon: { width: 64, height: 80, padding: 4, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  pedalLabel: { fontSize: 11, fontWeight: '600', color: C.text },
  pedalType: { fontSize: 10, color: C.muted },
  ledBtn: { height: 44, borderRadius: 8, backgroundColor: C.control, borderWidth: 1, borderColor: C.border, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  led: { width: 10, height: 10, borderRadius: 5 },
  ledText: { fontSize: 12, fontWeight: '600', color: C.text },
  ampBox: { width: 128, height: 80, borderRadius: 10, backgroundColor: C.card, alignItems: 'center', justifyContent: 'center', gap: 2 },
  ampTag: { fontSize: 10, fontWeight: '700', letterSpacing: 0.8, color: C.accent },
  ampType: { fontSize: 16, fontWeight: '700', color: C.text },
  ampSum: { fontSize: 10, color: C.muted },

  editPanel: { height: 150, flexDirection: 'row', gap: 20, paddingHorizontal: 16, paddingVertical: 12, backgroundColor: C.panel, borderTopWidth: 1, borderTopColor: '#2A2D33' },
  editLeft: { width: 210, gap: 6 },
  editTitle: { fontSize: 16, fontWeight: '700', color: C.text },
  typeBtn: { height: 44, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, borderRadius: 10, backgroundColor: C.control, borderWidth: 1, borderColor: C.border },
  typeName: { fontSize: 14, fontWeight: '600', color: C.text },
  typeRef: { fontSize: 10, color: C.muted },
  knobs: { flexGrow: 1, gap: 8, alignItems: 'center' },
  scrollTrack: { position: 'absolute', left: 0, right: 0, bottom: -4, height: 3, borderRadius: 2, backgroundColor: C.track },
  scrollThumb: { height: 3, borderRadius: 2, backgroundColor: C.accent },
  colors: { justifyContent: 'center', gap: 6 },
  chip: { width: 44, height: 38, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  chipText: { fontSize: 13, fontWeight: '700' },

  sheetWrap: { position: 'absolute', left: 0, right: 0, top: 52, bottom: 0, paddingHorizontal: 16, paddingVertical: 10, gap: 8, overflow: 'hidden' },
  sheetHead: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: -8 },
  seg: { flexDirection: 'row', gap: 2, padding: 2, borderRadius: 10, backgroundColor: C.control },
  segBtn: { height: 40, paddingHorizontal: 12, borderRadius: 8, justifyContent: 'center' },
  segOn: { backgroundColor: C.accentFill },
  segText: { fontSize: 12, fontWeight: '600', color: C.text },
  closeBtn: { width: 44, height: 44, borderRadius: 10, backgroundColor: C.panel, borderWidth: 1, borderColor: C.border, alignItems: 'center', justifyContent: 'center' },
  closeText: { fontSize: 16, color: C.text },
  // a sombra do item escolhido passa ~14 px da borda: a área de rolagem ganha essa folga (e a margem
  // negativa mantém os ícones alinhados com o título)
  gridScroll: { marginHorizontal: -14, marginBottom: -10 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, padding: 14, paddingBottom: 24 },
  item: { width: 62, alignItems: 'center', gap: 3, paddingVertical: 5, paddingHorizontal: 4, borderRadius: 8, backgroundColor: 'rgba(30,32,36,0.55)' },
  itemText: { fontSize: 9, fontWeight: '600', lineHeight: 11, textAlign: 'center', color: C.text },

  chanMenu: { position: 'absolute', top: 56, left: 16, width: 280, padding: 6, gap: 2, borderRadius: 12, backgroundColor: C.panel, borderWidth: 1, borderColor: C.border, boxShadow: '0 12px 32px rgba(0,0,0,0.5)' },
  chanItem: { height: 44, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, borderRadius: 8 },
  chanItemName: { fontSize: 14, color: C.text },
});
