/**
 * Aba Presets: biblioteca no celular. Tocar = carrega o preset no som atual do amp (patch temporário);
 * segurar = renomear/apagar. "Guardar som atual" lê o patch inteiro; "Copiar canais" lê os 4 canais.
 * Exibição em blocos (grade) ou lista, lembrada no arquivo.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, FlatList, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import Reanimated from 'react-native-reanimated';
import Svg, { Path, Rect } from 'react-native-svg';
import { CHAIN_BLOCK, PedalKey, typeOf } from '../amp/effects';
import { PATCH_BLOCKS } from '../amp/patch';
import type { Presets } from '../amp/presetStore';
import { Preset, TAGS, TAG_CHANNEL, View as ViewMode, filterPresets, tagChips } from '../amp/presets';
import { PanelState, useKatana } from '../amp/state';
import { AMP, AMP_TYPES, CHANNELS, channelLabel } from '../protocol/katana';
import { ChannelPicker, confirmWrite } from './ChannelPicker';
import { UI } from '../protocol/params';
import { enterItem, fadeIn } from '../ui/motion';
import { PedalIcon } from '../ui/PedalIcon';
import { C } from '../ui/theme';
import { SyncUi, syncPresets, usePresetSyncUi } from '../cloud/presetSyncService';
import { useCloudStatus } from '../cloud/session';
import { CloudIcon } from './cloudUi';

type Katana = ReturnType<typeof useKatana>;
type Busy = { text: string; done: number; total: number } | null;
type Dlg = { mode: 'new' } | { mode: 'edit'; id: string } | null;

/** Pedais ligados no preset, na ordem da chain dele. */
function pedalsOn(p: PanelState) {
  const chain = (UI.chain_orders[p.chain] ?? UI.chain_orders[3]).map((n) => CHAIN_BLOCK[n]);
  return chain
    .filter((b): b is PedalKey => !!b && b !== 'amp')
    .filter((b) => (b === 'pedalfx' ? p.pedalfx.on : p.fx[b].on))
    .map((b) => (b === 'pedalfx' ? typeOf(b, p.pedalfx.type) : typeOf(b, p.fx[b].types[p.fx[b].color])))
    .filter((t) => !!t);
}

export function PresetsTab({ k, pr, insetLeft, insetRight }: { k: Katana; pr: Presets; insetLeft: number; insetRight: number }) {
  const [q, setQ] = useState('');
  const [tag, setTag] = useState<string | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [dlg, setDlg] = useState<Dlg>(null);
  const [toast, setToast] = useState<{ text: string; undo?: () => void } | null>(null);
  const [toChan, setToChan] = useState<Preset | null>(null); // escolhendo o canal para gravar este preset
  const running = useRef(false); // trava já no toque (o estado `busy` só muda no próximo render)
  const view = pr.lib.view;
  const shown = useMemo(() => filterPresets(pr.lib.presets, q, tag), [pr.lib.presets, q, tag]);
  const chips = tagChips(pr.lib.presets);
  const [tagOpen, setTagOpen] = useState(false);

  // nuvem: sincroniza ao abrir a aba (sem nuvem configurada não faz nada); conflito vira aviso
  const sync = usePresetSyncUi();
  useEffect(() => {
    syncPresets().catch(() => {});
  }, []);
  const lastNote = useRef<string | undefined>(undefined);
  useEffect(() => {
    const note = sync.state === 'ok' ? sync.note : undefined;
    if (note && note !== lastNote.current) setToast({ text: note });
    lastNote.current = note;
  }, [sync]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  const run = async (text: string, total: number, job: (step: (done: number) => void) => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy({ text, done: 0, total });
    try {
      await job((done) => setBusy({ text, done, total }));
    } catch (e) {
      Alert.alert('Não deu certo', e instanceof Error ? e.message : String(e));
    } finally {
      running.current = false;
      setBusy(null);
    }
  };

  const load = (p: Preset) =>
    run(`Carregando “${p.name}” no amp…`, PATCH_BLOCKS.length, async (step) => {
      await k.actions.loadDump(p.dump, step);
      pr.setActiveId(p.id);
      setToast({ text: `“${p.name}” no amp · os canais não mudaram` });
    });

  const copyChannels = () =>
    Alert.alert('Copiar os canais do amp?', 'Os 4 canais (A: CH1 a B: CH2) entram na biblioteca como presets. Só leitura: nada muda no amp.', [
      { text: 'Cancelar', style: 'cancel' },
      {
        text: 'Copiar',
        onPress: () => {
          const chans = CHANNELS.filter((c) => c.patch !== 0);
          const n = PATCH_BLOCKS.length;
          run('Copiando os canais do amp…', chans.length * n, async (step) => {
            const items = [];
            const failed: string[] = [];
            for (let i = 0; i < chans.length; i++) {
              const c = chans[i];
              try {
                const dump = await k.actions.readStored(c.patch, (d) => step(i * n + d));
                items.push({ name: k.names[c.patch]?.trim() || c.label, tag: TAG_CHANNEL, dump, from: c.label });
              } catch (e) {
                console.log(`[presets] lendo ${c.label}: ${e}`);
                failed.push(c.label); // leitura parcial: guarda os canais que vieram inteiros
              }
            }
            if (items.length) pr.addMany(items);
            setTag(null);
            if (failed.length) {
              Alert.alert(
                items.length ? 'Alguns canais não vieram' : 'Não deu para copiar os canais',
                `Sem resposta do amp lendo ${failed.join(', ')}.` + (items.length ? ` Os outros ${items.length} foram copiados.` : ''),
              );
            } else setToast({ text: `${items.length} canais copiados` });
          });
        },
      },
    ]);

  /** Preset → canal: carrega no som atual (writeTemp) e grava com PATCH_WRITE, como o Salvar do topo. */
  const writeToChannel = async (p: Preset, patch: number) => {
    setToChan(null);
    if (running.current || !(await confirmWrite(patch, k.names[patch], `“${p.name}”`))) return;
    const label = channelLabel(patch);
    run(`Gravando “${p.name}” em ${label}…`, PATCH_BLOCKS.length + 1, async (step) => {
      await k.actions.loadDump(p.dump, step);
      const r = await k.actions.savePatch(patch, p.name);
      step(PATCH_BLOCKS.length + 1);
      if (r.verified) setToast({ text: `“${p.name}” gravado em ${label}` });
      else Alert.alert('Gravado, mas a conferência falhou', `O amp confirmou, mas relendo ${label} o nome ou o AMP não bateram. Confira no amp.`);
    });
  };

  const menu = (p: Preset) =>
    Alert.alert(p.name, p.from ? `copiado de ${p.from}` : undefined, [
      { text: 'Renomear', onPress: () => setDlg({ mode: 'edit', id: p.id }) },
      {
        text: 'Apagar',
        style: 'destructive',
        onPress: () => {
          const undo = pr.remove(p.id);
          setToast({ text: `“${p.name}” apagado`, undo });
        },
      },
      { text: 'Cancelar', style: 'cancel' },
    ]);

  const pad = { paddingLeft: 16 + insetLeft, paddingRight: 16 + insetRight };

  return (
    <View style={{ flex: 1, backgroundColor: C.band }}>
      <View style={[styles.head, pad]}>
        <TextInput
          value={q}
          onChangeText={setQ}
          placeholder="Buscar preset"
          placeholderTextColor={C.faint}
          style={styles.search}
          accessibilityLabel="Buscar preset"
        />
        <Pressable
          onPress={() => setTagOpen(!tagOpen)}
          style={[styles.chip, styles.filterRow, tag != null && styles.chipOn]}
          accessibilityRole="button"
          accessibilityLabel={`Filtrar por estilo: ${tag ?? 'todos'}`}
        >
          <Text style={[styles.chipText, tag != null && { color: '#FFFFFF' }]}>{tag ?? 'Todos os estilos'}</Text>
          <Text style={[styles.chipText, { color: tag != null ? '#FFFFFF' : C.muted }]}>▾</Text>
        </Pressable>
        <View style={{ flex: 1 }} />
        <SyncBadge ui={sync} onPress={(text) => {
          setToast({ text });
          syncPresets().catch(() => {});
        }} />
        <View style={styles.seg} accessibilityRole="radiogroup" accessibilityLabel="Exibição">
          {(['grid', 'list'] as ViewMode[]).map((v) => (
            <Pressable
              key={v}
              onPress={() => pr.setView(v)}
              style={[styles.segBtn, view === v && styles.segOn]}
              accessibilityLabel={v === 'grid' ? 'Blocos' : 'Lista'}
              accessibilityState={{ selected: view === v }}
            >
              <ViewIcon mode={v} on={view === v} />
            </Pressable>
          ))}
        </View>
        <Pressable onPress={copyChannels} style={[styles.btn, { width: 44, paddingHorizontal: 0, alignItems: 'center' }]} accessibilityLabel="Copiar os canais do amp para a biblioteca">
          <Svg width={18} height={18} viewBox="0 0 24 24">
            <Path d="M12 3v12M7 10l5 5 5-5M5 19h14" fill="none" stroke={C.text} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
          </Svg>
        </Pressable>
        <Pressable onPress={() => setDlg({ mode: 'new' })} style={[styles.btn, styles.btnPrimary]}>
          <Text style={[styles.btnText, { color: '#FFFFFF' }]}>+ Guardar</Text>
        </Pressable>
      </View>
      {tagOpen && (
        <>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setTagOpen(false)} accessibilityLabel="Fechar filtro" />
          <View style={[styles.tagMenu, { left: 16 + insetLeft + 178 }]}>
            {[null, ...chips].map((t) => (
              <Pressable
                key={t ?? 'todos'}
                onPress={() => {
                  setTag(t);
                  setTagOpen(false);
                }}
                style={[styles.tagItem, tag === t && styles.chipOn]}
                accessibilityState={{ selected: tag === t }}
              >
                <Text style={[styles.chipText, tag === t && { color: '#FFFFFF' }]}>{t ?? 'Todos'}</Text>
              </Pressable>
            ))}
          </View>
        </>
      )}

      <FlatList
        key={view} // numColumns não pode mudar sem recriar a lista
        data={shown}
        keyExtractor={(p) => p.id}
        numColumns={view === 'grid' ? 3 : 1}
        columnWrapperStyle={view === 'grid' ? { gap: 10 } : undefined}
        contentContainerStyle={[{ gap: view === 'grid' ? 10 : 6, paddingBottom: 16 }, pad]}
        ListEmptyComponent={<Empty any={pr.lib.presets.length > 0} />}
        renderItem={({ item, index }) => {
          const sum = pr.summaries[item.id];
          const props = {
            p: item,
            sum,
            active: pr.activeId === item.id,
            onLoad: () => load(item),
            onMenu: () => menu(item),
            onChannel: () => setToChan(item),
          };
          return (
            <Reanimated.View entering={enterItem(index, 30, 240)} style={view === 'grid' ? { flex: 1 / 3 } : undefined}>
              {view === 'grid' ? <Card {...props} /> : <Row {...props} />}
            </Reanimated.View>
          );
        }}
      />

      {dlg && (
        <SaveDialog
          k={k}
          preset={dlg.mode === 'edit' ? pr.lib.presets.find((p) => p.id === dlg.id) ?? null : null}
          onClose={() => setDlg(null)}
          onSave={(name, t) => {
            if (dlg.mode === 'edit') {
              pr.update(dlg.id, { name, tag: t });
              setDlg(null);
              return;
            }
            setDlg(null);
            run('Lendo o som atual do amp…', PATCH_BLOCKS.length, async (step) => {
              const dump = await k.actions.readCurrent(step);
              const p = pr.add(name, t, dump);
              pr.setActiveId(p.id);
              setTag(null);
              setQ('');
              setToast({ text: `“${p.name}” guardado no celular` });
            });
          }}
        />
      )}

      {toChan && (
        <ChannelPicker
          title={`Gravar “${toChan.name}” em qual canal?`}
          subtitle="O preset vai para o som atual e é gravado no canal escolhido."
          names={k.names}
          current={k.panel?.patch}
          onPick={(patch) => writeToChannel(toChan, patch)}
          onClose={() => setToChan(null)}
        />
      )}

      {busy && (
        <Reanimated.View entering={fadeIn} style={styles.backdrop}>
          <View style={styles.busyCard}>
            <Text style={styles.busyText}>{busy.text}</Text>
            <View style={styles.bar}>
              <View style={[styles.barFill, { width: `${Math.round((busy.done / Math.max(1, busy.total)) * 100)}%` }]} />
            </View>
          </View>
        </Reanimated.View>
      )}

      {toast && (
        <Reanimated.View entering={fadeIn} style={styles.toast} accessibilityLiveRegion="polite">
          <Text style={styles.toastText}>{toast.text}</Text>
          {toast.undo && (
            <Pressable
              onPress={() => {
                toast.undo?.();
                setToast(null);
              }}
              style={styles.undo}
            >
              <Text style={styles.undoText}>Desfazer</Text>
            </Pressable>
          )}
        </Reanimated.View>
      )}
    </View>
  );
}

/**
 * Estado da sincronização com a nuvem (ícone discreto, tamanho fixo: não mexe no layout ao mudar). Some sem nuvem
 * configurada/sem login. Tocar = mostra o estado e sincroniza agora.
 */
function SyncBadge({ ui, onPress }: { ui: SyncUi; onPress: (text: string) => void }) {
  const st = useCloudStatus();
  if (st.phase !== 'signedIn') return null;
  const [color, mark, text]: [string, 'ok' | 'off' | 'sync' | 'err', string] =
    ui.state === 'syncing'
      ? [C.accent, 'sync', 'Sincronizando com a nuvem…']
      : ui.state === 'ok'
        ? [C.muted, 'ok', `Presets sincronizados às ${new Date(ui.at).toLocaleTimeString().slice(0, 5)}`]
        : ui.state === 'offline'
          ? [C.warn, 'off', `Sem conexão: ${ui.pending} mudança(s) esperando para subir`]
          : ui.state === 'error'
            ? ['#F85149', 'err', `Nuvem: ${ui.message}`]
            : [C.faint, 'sync', 'Sincronizar com a nuvem'];
  return (
    <Pressable onPress={() => onPress(text)} style={styles.syncBadge} accessibilityRole="button" accessibilityLabel={text} hitSlop={4}>
      <CloudIcon color={color} mark={mark} size={20} />
    </Pressable>
  );
}

type ItemProps = { p: Preset; sum: PanelState | undefined; active: boolean; onLoad: () => void; onMenu: () => void; onChannel: () => void };

function describe(sum: PanelState | undefined) {
  if (!sum) return { sub: '…', pedals: [] as NonNullable<ReturnType<typeof typeOf>>[] };
  const pedals = pedalsOn(sum) as NonNullable<ReturnType<typeof typeOf>>[];
  const amp = AMP_TYPES[sum.amp[AMP.type]] ?? 'AMP';
  return { sub: amp + ' · ' + (pedals.length ? pedals.map((t) => t.name).join(', ') : 'sem pedais'), pedals };
}

function Card({ p, sum, active, onLoad, onMenu, onChannel }: ItemProps) {
  const { sub, pedals } = describe(sum);
  return (
    <View style={[styles.card, active && styles.cardOn]}>
      <Pressable onPress={onLoad} onLongPress={onMenu} style={styles.cardMain} accessibilityLabel={`Carregar ${p.name} no amp`} accessibilityHint="Segure para renomear ou apagar">
        <View style={styles.nameRow}>
          <Text style={styles.name} numberOfLines={1}>{p.name}</Text>
          {active && <Text style={styles.badge}>NO AMP</Text>}
        </View>
        <Text style={styles.sub} numberOfLines={1}>{sub}</Text>
        <View style={styles.icons}>
          {pedals.length ? pedals.map((t, i) => <PedalIcon key={i} type={t} height={28} />) : <Text style={styles.none}>só o amp</Text>}
        </View>
      </Pressable>
      <View style={styles.cardFoot}>
        <Text style={styles.tag}>{p.tag}</Text>
        <Pressable onPress={onChannel} style={styles.link}>
          <Text style={styles.linkText}>Gravar em canal ›</Text>
        </Pressable>
      </View>
    </View>
  );
}

function Row({ p, sum, active, onLoad, onMenu, onChannel }: ItemProps) {
  const { sub, pedals } = describe(sum);
  return (
    <View style={[styles.row, active && styles.cardOn]}>
      <Pressable onPress={onLoad} onLongPress={onMenu} style={styles.rowMain} accessibilityLabel={`Carregar ${p.name} no amp`} accessibilityHint="Segure para renomear ou apagar">
        <View style={[styles.icons, { width: 132, height: 36 }]}>
          {pedals.length ? pedals.slice(0, 6).map((t, i) => <PedalIcon key={i} type={t} height={28} />) : <Text style={styles.none}>só o amp</Text>}
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <View style={styles.nameRow}>
            <Text style={styles.name} numberOfLines={1}>{p.name}</Text>
            {active && <Text style={styles.badge}>NO AMP</Text>}
          </View>
          <Text style={styles.sub} numberOfLines={1}>{sub}{p.from ? ` · de ${p.from}` : ''}</Text>
        </View>
        <Text style={styles.tag}>{p.tag}</Text>
      </Pressable>
      <Pressable onPress={onChannel} style={styles.link}>
        <Text style={styles.linkText}>Gravar em canal ›</Text>
      </Pressable>
    </View>
  );
}

function Empty({ any }: { any: boolean }) {
  return (
    <View style={styles.empty}>
      <Text style={styles.emptyTitle}>{any ? 'Nenhum preset com esse filtro' : 'Nenhum preset ainda'}</Text>
      {!any && (
        <Text style={styles.emptyText}>
          “Guardar som atual” lê o som que está no amp agora. O botão com a seta para baixo copia os 4 canais do amp — bom como cópia de segurança.
        </Text>
      )}
    </View>
  );
}

function ViewIcon({ mode, on }: { mode: ViewMode; on: boolean }) {
  const c = on ? '#FFFFFF' : C.text;
  return (
    <Svg width={18} height={18} viewBox="0 0 24 24">
      {mode === 'grid' ? (
        <>
          <Rect x={3} y={4} width={7.5} height={7} rx={1.5} fill="none" stroke={c} strokeWidth={2} />
          <Rect x={13.5} y={4} width={7.5} height={7} rx={1.5} fill="none" stroke={c} strokeWidth={2} />
          <Rect x={3} y={14} width={7.5} height={7} rx={1.5} fill="none" stroke={c} strokeWidth={2} />
          <Rect x={13.5} y={14} width={7.5} height={7} rx={1.5} fill="none" stroke={c} strokeWidth={2} />
        </>
      ) : (
        <Path d="M4 6h16M4 12h16M4 18h16" stroke={c} strokeWidth={2} strokeLinecap="round" />
      )}
    </Svg>
  );
}

function SaveDialog({ k, preset, onClose, onSave }: { k: Katana; preset: Preset | null; onClose: () => void; onSave: (name: string, tag: string) => void }) {
  const [name, setName] = useState(preset?.name ?? k.panel?.name.trim() ?? '');
  const [tag, setTag] = useState(preset?.tag ?? TAGS[0]);
  const tags: string[] = preset?.tag === TAG_CHANNEL ? [...TAGS, TAG_CHANNEL] : [...TAGS];
  return (
    <Reanimated.View entering={fadeIn} style={[styles.backdrop, { justifyContent: 'flex-start', paddingTop: 24 }]}>
      <View style={styles.dlg}>
        <Text style={styles.dlgTitle}>{preset ? 'Renomear preset' : 'Guardar som atual'}</Text>
        <TextInput
          value={name}
          onChangeText={setName}
          maxLength={16}
          autoFocus
          style={styles.input}
          accessibilityLabel="Nome do preset"
          placeholder="Nome (até 16 letras)"
          placeholderTextColor={C.faint}
        />
        <View style={styles.chips}>
          <Text style={[styles.sub, { marginRight: 4 }]}>Estilo</Text>
          {tags.map((t) => (
            <Pressable key={t} onPress={() => setTag(t)} style={[styles.chip, tag === t && styles.chipOn]}>
              <Text style={[styles.chipText, tag === t && { color: '#FFFFFF' }]}>{t}</Text>
            </Pressable>
          ))}
        </View>
        <Text style={styles.sub}>{preset ? 'Muda só no celular.' : 'Fica guardado no celular. Os canais do amp não mudam.'}</Text>
        <View style={{ flexDirection: 'row', gap: 10, justifyContent: 'flex-end' }}>
          <Pressable onPress={onClose} style={styles.btn}>
            <Text style={styles.btnText}>Cancelar</Text>
          </Pressable>
          <Pressable onPress={() => onSave(name, tag)} style={[styles.btn, styles.btnPrimary]}>
            <Text style={[styles.btnText, { color: '#FFFFFF' }]}>{preset ? 'Salvar' : 'Guardar'}</Text>
          </Pressable>
        </View>
      </View>
    </Reanimated.View>
  );
}

const styles = StyleSheet.create({
  syncBadge: { width: 36, height: 44, alignItems: 'center', justifyContent: 'center' },
  head: { height: 60, flexDirection: 'row', alignItems: 'center', gap: 8 },
  search: { width: 170, height: 44, paddingHorizontal: 12, borderRadius: 10, backgroundColor: C.panel, borderWidth: 1, borderColor: C.border, color: C.text, fontSize: 14 },
  chips: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  filterRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  tagMenu: { position: 'absolute', top: 58, width: 170, padding: 6, gap: 4, borderRadius: 12, backgroundColor: C.panel, borderWidth: 1, borderColor: C.line, zIndex: 10, elevation: 8 },
  tagItem: { height: 38, paddingHorizontal: 12, borderRadius: 8, justifyContent: 'center' },
  chip: { height: 36, paddingHorizontal: 12, borderRadius: 18, borderWidth: 1, borderColor: C.border2, justifyContent: 'center' },
  chipOn: { backgroundColor: C.accentFill, borderColor: C.accentFill },
  chipText: { fontSize: 12, fontWeight: '600', color: C.text },
  seg: { flexDirection: 'row', gap: 2, padding: 2, borderRadius: 10, backgroundColor: C.control },
  segBtn: { width: 44, height: 40, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  segOn: { backgroundColor: C.accentFill },
  btn: { height: 44, paddingHorizontal: 14, borderRadius: 10, borderWidth: 1, borderColor: C.border2, justifyContent: 'center' },
  btnPrimary: { backgroundColor: C.accentFill, borderColor: C.accentFill },
  btnText: { fontSize: 14, fontWeight: '700', color: C.text },
  card: { borderRadius: 12, backgroundColor: C.panel, borderWidth: 2, borderColor: 'transparent', overflow: 'hidden' },
  cardOn: { borderColor: C.accent },
  cardMain: { paddingHorizontal: 12, paddingTop: 10, paddingBottom: 6, gap: 4 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  name: { flexShrink: 1, fontSize: 16, fontWeight: '700', color: C.text },
  badge: { fontSize: 10, fontWeight: '700', color: C.accent },
  sub: { fontSize: 11, color: C.muted },
  icons: { flexDirection: 'row', alignItems: 'center', gap: 4, height: 30, overflow: 'hidden' },
  none: { fontSize: 11, color: C.faint },
  cardFoot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 12, paddingRight: 4, paddingBottom: 4 },
  tag: { fontSize: 11, fontWeight: '600', color: C.muted, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10, backgroundColor: C.control, overflow: 'hidden' },
  link: { height: 44, paddingHorizontal: 10, justifyContent: 'center' },
  linkText: { fontSize: 12, fontWeight: '600', color: C.accent },
  row: { minHeight: 56, flexDirection: 'row', alignItems: 'center', borderRadius: 10, backgroundColor: C.panel, borderWidth: 2, borderColor: 'transparent', paddingRight: 4 },
  rowMain: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, paddingVertical: 8 },
  empty: { paddingVertical: 40, alignItems: 'center', gap: 6 },
  emptyTitle: { fontSize: 15, fontWeight: '700', color: C.text },
  emptyText: { fontSize: 13, color: C.muted, textAlign: 'center', maxWidth: 460, lineHeight: 19 },
  backdrop: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'center', zIndex: 10 },
  busyCard: { width: 360, padding: 18, borderRadius: 14, backgroundColor: C.panel, borderWidth: 1, borderColor: C.border, gap: 12 },
  busyText: { fontSize: 14, fontWeight: '600', color: C.text },
  bar: { height: 6, borderRadius: 3, backgroundColor: C.control, overflow: 'hidden' },
  barFill: { height: 6, backgroundColor: C.accent },
  dlg: { width: 420, padding: 18, borderRadius: 14, backgroundColor: C.panel, borderWidth: 1, borderColor: C.border, gap: 12 },
  dlgTitle: { fontSize: 18, fontWeight: '700', color: C.text },
  input: { height: 44, paddingHorizontal: 12, borderRadius: 10, backgroundColor: C.control, borderWidth: 1, borderColor: C.border2, color: C.text, fontSize: 15 },
  toast: { position: 'absolute', bottom: 14, alignSelf: 'center', minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 16, paddingRight: 6, borderRadius: 10, backgroundColor: '#2C2F35', borderWidth: 1, borderColor: C.border2, zIndex: 11 },
  toastText: { fontSize: 13, color: C.text },
  undo: { height: 36, paddingHorizontal: 10, justifyContent: 'center' },
  undoText: { fontSize: 13, fontWeight: '700', color: C.accent },
});
