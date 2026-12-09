/**
 * Configurações: as globais do amp (região SYSTEM, como a janela SYSTEM do BTS: LINE OUT, GLOBAL EQ,
 * USB, POWER AMP IN, MIDI), as preferências do app e "Sobre". Abre por cima de tudo (engrenagem no
 * topo, SettingsButton) e lê o SYSTEM do amp ao abrir. Rótulos, faixas e listas são os do BTS.
 */
import { ReactNode, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Reanimated from 'react-native-reanimated';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Path } from 'react-native-svg';
import appJson from '../../app.json';
import { useKatana } from '../amp/state';
import { useSystem, SystemState } from '../amp/system';
import { SYS_SECTIONS, SysControl, SysSection, describeIdentity, getValue, visible } from '../amp/systemModel';
import { MotionPref, VIDEO_QUALITIES } from '../prefs/model';
import { usePref } from '../prefs/store';
import { COLORS } from '../protocol/katana';
import { showValue } from '../protocol/params';
import { Knob } from '../ui/Knob';
import { BackupPage } from './BackupPage';
import { CloudPage } from './CloudPage';
import { ReportPage } from './ReportPage';
import { captureForReport } from '../cloud/screenshot';
import { VSlider } from '../ui/VSlider';
import { EditableValue } from '../ui/EditableValue';
import { enterItem, fadeIn, tabIn } from '../ui/motion';
import { C, glow } from '../ui/theme';
import { draftText, parseTyped } from '../ui/valueInput';

type Katana = ReturnType<typeof useKatana>;
type Page = string; // chave da seção SYSTEM, 'backup', 'prefs', 'about', 'cloud' ou 'report'

const NAV: { group: string; items: { key: Page; label: string }[] }[] = [
  { group: 'AMP · GLOBAL', items: SYS_SECTIONS.map((s) => ({ key: s.key, label: s.label })) },
  { group: 'APP', items: [{ key: 'backup', label: 'Backup' }, { key: 'prefs', label: 'Preferências' }, { key: 'about', label: 'Sobre' }] },
  { group: 'NUVEM', items: [{ key: 'cloud', label: 'Nuvem' }, { key: 'report', label: 'Reportar bug / ideia' }] },
];
const ORDER = NAV.flatMap((g) => g.items.map((i) => i.key));

/** Explicação curta (em português) dos controles de nome menos óbvio. */
const HELP: Record<string, string> = {
  'usb-setting-mix-level-dial': 'Volume, no amp, do som que chega pelo USB (música do celular/computador).',
  'usb-setting-effect-out-level-dial': 'Nível do som com efeitos que sai pelo USB (gravação, canais 1/2).',
  'usb-setting-dry-out-level-dial': 'Nível da guitarra seca (sem efeitos) que sai pelo USB (canais 3/4).',
  'usb-setting-to-effect-level-dial': 'Nível do áudio do USB que entra nos efeitos do amp (re-amp).',
  'usb-setting-loop-back-btn': 'Devolve pelo USB o som que veio do USB (grava junto com a música).',
};

/**
 * Engrenagem para a barra do topo: abre as Configurações por cima da tela atual. Segurar = atalho para
 * "Reportar bug / ideia". Nos dois casos o print da tela atual é tirado antes de abrir (vai no reporte, se o
 * usuário quiser).
 */
export function SettingsButton({ k }: { k: Katana }) {
  const [open, setOpen] = useState<Page | null>(null);
  const busy = useRef(false);
  const openAt = async (p: Page) => {
    if (busy.current) return;
    busy.current = true;
    await captureForReport();
    busy.current = false;
    setOpen(p);
  };
  return (
    <>
      <Pressable
        onPress={() => openAt(SYS_SECTIONS[0].key)}
        onLongPress={() => openAt('report')}
        style={styles.gear}
        hitSlop={4}
        accessibilityLabel="Configurações"
        accessibilityHint="Segure para reportar um bug ou sugerir uma ideia"
      >
        <GearIcon />
      </Pressable>
      {open != null && (
        <Modal
          visible
          transparent
          animationType="none"
          onRequestClose={() => setOpen(null)}
          supportedOrientations={['landscape', 'landscape-left', 'landscape-right']}
          statusBarTranslucent
          navigationBarTranslucent
        >
          {/* transparente + fundo escuro próprio: o Modal opaco do Android abre branco antes de desenhar (piscava) */}
          <View style={{ flex: 1, backgroundColor: C.bg }}>
            <SettingsScreen k={k} initialPage={open} onClose={() => setOpen(null)} />
          </View>
        </Modal>
      )}
    </>
  );
}

export function SettingsScreen({ k, onClose, initialPage }: { k: Katana; onClose: () => void; initialPage?: Page }) {
  const [page, setPage] = useState<Page>(initialPage ?? SYS_SECTIONS[0].key);
  const [dir, setDir] = useState(1);
  const insets = useSafeAreaInsets();
  const sys = useSystem(k.ampRef, k.status === 'ready' && k.link === 'ok');
  const go = (p: Page) => {
    if (p === page) return;
    setDir(ORDER.indexOf(p) > ORDER.indexOf(page) ? 1 : -1);
    setPage(p);
  };
  const sec = SYS_SECTIONS.find((s) => s.key === page);
  const conn = k.link === 'reconnecting' ? 'RECONECTANDO' : k.kind === 'usb' ? 'USB' : 'DESCONECTADO';

  return (
    <Reanimated.View entering={fadeIn} style={styles.root}>
      <StatusBar hidden />
      <View style={[styles.top, { paddingLeft: 16 + insets.left, paddingRight: 16 + insets.right }]}>
        <Pressable onPress={onClose} style={styles.iconBtn} accessibilityLabel="Voltar">
          <Svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke={C.text} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
            <Path d="M15 18l-6-6 6-6" />
          </Svg>
        </Pressable>
        <Text style={styles.topTitle}>Configurações</Text>
        <View style={{ flex: 1 }} />
        <SysStatusText sys={sys} />
        <View style={styles.conn}>
          <View style={[styles.connDot, { backgroundColor: conn === 'USB' ? C.ok : C.warn }]} />
          <Text style={styles.connText}>{conn}</Text>
        </View>
        <Pressable
          onPress={sys.reload}
          disabled={sys.status === 'loading'}
          style={[styles.btn, sys.status === 'loading' && { opacity: 0.4 }]}
          accessibilityLabel="Ler as configurações do amp de novo"
        >
          <Text style={styles.btnText}>Ler de novo</Text>
        </Pressable>
      </View>

      <View style={{ flex: 1, flexDirection: 'row' }}>
        <ScrollView style={[styles.nav, { width: 172 + insets.left }]} contentContainerStyle={{ paddingLeft: 10 + insets.left, paddingRight: 10, paddingVertical: 8 }}>
          {NAV.map((g) => (
            <View key={g.group}>
              <Text style={styles.navGroup}>{g.group}</Text>
              {g.items.map((it) => (
                <Pressable
                  key={it.key}
                  onPress={() => go(it.key)}
                  style={[styles.navItem, page === it.key && styles.navOn]}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: page === it.key }}
                >
                  <Text style={[styles.navText, page === it.key && { color: C.text }]} numberOfLines={1}>{it.label}</Text>
                </Pressable>
              ))}
            </View>
          ))}
        </ScrollView>

        <Reanimated.View key={page} entering={tabIn(dir)} style={{ flex: 1 }}>
          <ScrollView contentContainerStyle={[styles.content, { paddingRight: 20 + insets.right }]}>
            {sec ? (
              <SystemPage sec={sec} sys={sys} />
            ) : page === 'backup' ? (
              <BackupPage k={k} sys={sys} />
            ) : page === 'prefs' ? (
              <PrefsPage />
            ) : page === 'cloud' ? (
              <CloudPage />
            ) : page === 'report' ? (
              <ReportPage k={k} onGoCloud={() => go('cloud')} />
            ) : (
              <AboutPage k={k} />
            )}
          </ScrollView>
        </Reanimated.View>
      </View>
    </Reanimated.View>
  );
}

function SysStatusText({ sys }: { sys: SystemState }) {
  const [d, t] = sys.progress;
  const txt =
    sys.status === 'loading' ? `Lendo do amp… ${d}/${t}` : sys.status === 'error' ? 'Não consegui ler' : sys.error ? 'Erro na escrita' : '';
  if (!txt) return null;
  return <Text style={[styles.statusText, (sys.status === 'error' || sys.error) && { color: C.warn }]}>{txt}</Text>;
}

// ---------------------------------------------------------------------------------------------
// Seções do amp

type Run = { kind: 'choice' | 'knob' | 'slider' | 'select'; ctls: SysControl[] };

/** Agrupa controles seguidos do mesmo jeito (botões numa linha, knobs numa linha, listas em colunas). */
function runsOf(ctls: SysControl[]): Run[] {
  const out: Run[] = [];
  for (const c of ctls) {
    const kind = c.widget === 'seg' || c.widget === 'color' ? 'choice' : c.widget;
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.ctls.push(c);
    else out.push({ kind, ctls: [c] });
  }
  return out;
}

function SystemPage({ sec, sys }: { sec: SysSection; sys: SystemState }) {
  const mem = sys.mem;
  const get = (c: SysControl) => getValue(c, sec, mem);
  const set = (c: SysControl, v: number) => sys.set(sec, c, v);
  const shown = sec.controls.filter((c) => visible(c, sec, mem));
  const ready = sys.status === 'ready';
  const help = shown.filter((c) => HELP[c.id]);

  const valueProps = (c: SysControl) => {
    const v = get(c);
    const named = !!(c.values?.length || c.options?.length);
    return {
      label: c.label,
      value: v,
      min: c.min,
      max: c.max,
      text: ready ? showValue(c, v) : '…',
      numeric: !named,
      draft: () => draftText(c, v),
      parse: (txt: string) => parseSys(c, txt),
      onChange: (nv: number) => set(c, nv),
    };
  };

  return (
    <View style={{ gap: 12 }}>
      <View style={{ gap: 3 }}>
        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 10 }}>
          <Text style={styles.title}>{sec.label}</Text>
          <Text style={styles.bts}>BTS: {sec.bts}</Text>
        </View>
        <Text style={styles.hint}>{sec.hint}</Text>
        <Text style={styles.note}>Vale para todos os canais e muda no amp na hora (não usa o botão Salvar).</Text>
      </View>

      {sys.status === 'error' ? (
        <View style={styles.errBox}>
          <Text style={styles.errText}>Não consegui ler as configurações: {sys.error}</Text>
          <Pressable onPress={sys.reload} style={[styles.btn, styles.btnPrimary]}>
            <Text style={[styles.btnText, { color: '#FFFFFF' }]}>Tentar de novo</Text>
          </Pressable>
        </View>
      ) : (
        <View style={{ gap: 14, opacity: ready ? 1 : 0.45 }} pointerEvents={ready ? 'auto' : 'none'}>
          {runsOf(shown).map((r, ri) => (
            <Reanimated.View key={`${ri}:${r.ctls.map((c) => c.id).join()}`} entering={enterItem(ri, 40)}>
              {r.kind === 'choice' ? (
                <View style={styles.choices}>
                  {r.ctls.map((c) =>
                    c.widget === 'color' ? (
                      <ColorChoice key={c.id} c={c} value={get(c)} onPick={(v) => set(c, v)} />
                    ) : (
                      <Seg key={c.id} label={c.label} options={c.options ?? []} value={get(c)} onPick={(v) => set(c, v)} />
                    ),
                  )}
                </View>
              ) : r.kind === 'knob' ? (
                <View style={styles.knobs}>
                  {r.ctls.map((c) => <Knob key={c.id} compact={r.ctls.length > 6} {...valueProps(c)} />)}
                </View>
              ) : r.kind === 'slider' ? (
                <View style={styles.bands}>
                  {r.ctls.map((c) => <VSlider key={c.id} {...valueProps(c)} label={c.label.replace('Hz', '')} />)}
                </View>
              ) : (
                <View style={styles.rows}>
                  {r.ctls.map((c) => <StepRow key={c.id} {...valueProps(c)} />)}
                </View>
              )}
            </Reanimated.View>
          ))}
          {help.length > 0 && (
            <View style={{ gap: 4 }}>
              {help.map((c) => (
                <Text key={c.id} style={styles.help}>
                  <Text style={{ color: C.text, fontWeight: '600' }}>{c.label}</Text> — {HELP[c.id]}
                </Text>
              ))}
            </View>
          )}
        </View>
      )}
    </View>
  );
}

/** Digitação: além do que o knob aceita, "16" acha "CC#16" e "3" acha "Ch.3" nas listas do MIDI. */
function parseSys(c: SysControl, txt: string): number | null {
  const v = parseTyped(c, txt);
  if (v != null) return v;
  const n = parseInt(txt.replace(/\D/g, ''), 10);
  if (!isFinite(n)) return null;
  const o = c.options?.find(([, t]) => parseInt(t.replace(/\D/g, ''), 10) === n);
  return o ? o[0] : null;
}

function Seg({ label, options, value, onPick }: { label: string; options: [number, string][]; value: number; onPick: (v: number) => void }) {
  return (
    <View style={{ gap: 4 }}>
      <Text style={styles.segLabel}>{label}</Text>
      <View style={styles.seg}>
        {options.map(([v, t]) => (
          <Pressable
            key={v}
            onPress={() => v !== value && onPick(v)}
            style={[styles.segBtn, v === value && styles.segOn]}
            accessibilityRole="button"
            accessibilityLabel={`${label}: ${t}`}
            accessibilityState={{ selected: v === value }}
          >
            <Text style={[styles.segText, v === value && { color: '#FFFFFF' }]} numberOfLines={1}>{t}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

/** Memória do GLOBAL EQ: verde, vermelho, amarelo (como os LEDs do amp). */
function ColorChoice({ c, value, onPick }: { c: SysControl; value: number; onPick: (v: number) => void }) {
  return (
    <View style={{ gap: 4 }}>
      <Text style={styles.segLabel}>{c.label}</Text>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {(c.options ?? []).map(([v, t]) => {
          const col = COLORS[v]?.hex ?? C.accent;
          const on = v === value;
          return (
            <Pressable
              key={v}
              onPress={() => !on && onPick(v)}
              style={[styles.colorBtn, on && { boxShadow: glow(col), borderColor: col }]}
              accessibilityLabel={`Memória ${t.toLowerCase()}`}
              accessibilityState={{ selected: on }}
            >
              <View style={[styles.colorDot, { backgroundColor: col, opacity: on ? 1 : 0.45 }]} />
              <Text style={[styles.segText, { color: on ? C.text : C.muted }]}>{t}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

/** Linha de lista longa (MIDI): rótulo, − valor +, tocar no valor para digitar. */
function StepRow(p: Parameters<typeof Knob>[0]) {
  const step = (d: number) => {
    const v = Math.max(p.min, Math.min(p.max, p.value + d));
    if (v !== p.value) p.onChange(v);
  };
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel} numberOfLines={1}>{p.label}</Text>
      <Pressable onPress={() => step(-1)} style={styles.stepBtn} accessibilityLabel={`${p.label}: menos`} disabled={p.value <= p.min}>
        <Text style={[styles.stepText, p.value <= p.min && { color: C.faint }]}>−</Text>
      </Pressable>
      <View style={styles.rowValue}>
        <EditableValue {...p} fontSize={13} inputWidth={70} />
      </View>
      <Pressable onPress={() => step(1)} style={styles.stepBtn} accessibilityLabel={`${p.label}: mais`} disabled={p.value >= p.max}>
        <Text style={[styles.stepText, p.value >= p.max && { color: C.faint }]}>+</Text>
      </Pressable>
    </View>
  );
}

// ---------------------------------------------------------------------------------------------
// Preferências do app e Sobre

function PrefsPage() {
  const [motion, setMotion] = usePref('reduceMotion');
  const [realNames, setRealNames] = usePref('realNames');
  const [videoQuality, setVideoQuality] = usePref('videoQuality');
  const [videoPreview, setVideoPreview] = usePref('videoPreview');
  const [sysReduce, setSysReduce] = useState<boolean | null>(null);
  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled().then(setSysReduce);
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setSysReduce);
    return () => sub.remove();
  }, []);
  const motionOpts: [number, string][] = [[0, 'SEGUIR O SISTEMA'], [1, 'REDUZIR'], [2, 'NORMAL']];
  const motionKeys: MotionPref[] = ['system', 'reduce', 'full'];
  return (
    <View style={{ gap: 16 }}>
      <View style={{ gap: 3 }}>
        <Text style={styles.title}>Preferências</Text>
        <Text style={styles.hint}>Ficam guardadas neste celular (não no amp).</Text>
      </View>
      <PrefBlock
        title="Reduzir movimento"
        text={`Transições e animações curtas da tela. No Android, "remover animações" está ${
          sysReduce == null ? '…' : sysReduce ? 'LIGADO' : 'desligado'
        }.`}
      >
        <Seg label="ANIMAÇÕES" options={motionOpts} value={motionKeys.indexOf(motion)} onPick={(i) => setMotion(motionKeys[i])} />
      </PrefBlock>
      <PrefBlock title="Nome dos pedais" text="O que aparece nos pedais, no pedal aberto e no seletor de tipo: o nome do Katana ou o pedal real em que ele se inspira.">
        <Seg label="MOSTRAR" options={[[0, 'NOME DO KATANA'], [1, 'PEDAL REAL']]} value={realNames ? 1 : 0} onPick={(v) => setRealNames(v === 1)} />
      </PrefBlock>
      <PrefBlock
        title="Vídeo da câmera"
        text="Resolução do vídeo gravado junto com a tomada no Studio e tamanho da prévia da câmera (grande = ocupa a altura do painel da forma de onda). Maior = arquivo maior. Se o celular não tiver a escolhida, usa a maior que tiver. Vale a partir da próxima gravação."
      >
        <Seg
          label="RESOLUÇÃO"
          options={[[0, '720p'], [1, '1080p'], [2, '4K']]}
          value={VIDEO_QUALITIES.indexOf(videoQuality)}
          onPick={(i) => setVideoQuality(VIDEO_QUALITIES[i])}
        />
        <Seg
          label="PRÉVIA"
          options={[[0, 'PEQUENA'], [1, 'GRANDE']]}
          value={videoPreview === 'large' ? 1 : 0}
          onPick={(i) => setVideoPreview(i === 1 ? 'large' : 'small')}
        />
      </PrefBlock>
    </View>
  );
}

function PrefBlock({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  return (
    <Reanimated.View entering={enterItem(0)} style={styles.prefBlock}>
      <Text style={styles.prefTitle}>{title}</Text>
      <Text style={styles.hint}>{text}</Text>
      {children}
    </Reanimated.View>
  );
}

function AboutPage({ k }: { k: Katana }) {
  const id = describeIdentity(k.ampRef.current?.identityReply ?? null);
  const rows: [string, string][] = [
    ['App', `${appJson.expo.name} ${appJson.expo.version}`],
    ['Conexão', k.kind === 'usb' ? 'USB (amp real)' : 'Amp simulado'],
    ['Modelo', id ? `${id.model} (código ${id.code})` : '—'],
    ['Revisão (identity)', id?.revision ?? '—'],
    ['Família / membro', id ? `${id.family} / ${id.member}` : '—'],
    ['Device ID', id?.deviceId ?? '—'],
    ['Identity reply', id?.raw ?? '—'],
  ];
  return (
    <View style={{ gap: 12 }}>
      <Text style={styles.title}>Sobre</Text>
      <View style={styles.table}>
        {rows.map(([a, b], i) => (
          <Reanimated.View key={a} entering={enterItem(i, 25)} style={[styles.tRow, i > 0 && styles.tLine]}>
            <Text style={styles.tKey}>{a}</Text>
            <Text style={styles.tVal} selectable>{b}</Text>
          </Reanimated.View>
        ))}
      </View>
      <Text style={styles.hint}>
        A versão do firmware (ex. 1.07) não vem na resposta do identity. Para ver no amp: ligue segurando [REVERB]; os LEDs
        mostram a versão.
      </Text>
    </View>
  );
}

function GearIcon() {
  return (
    <Svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke={C.text} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <Circle cx={12} cy={12} r={3} />
      <Path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </Svg>
  );
}

const styles = StyleSheet.create({
  gear: { width: 36, height: 44, alignItems: 'center', justifyContent: 'center' },
  root: { flex: 1, backgroundColor: C.bg },
  top: { height: 52, flexDirection: 'row', alignItems: 'center', gap: 10, borderBottomWidth: 1, borderBottomColor: C.line },
  topTitle: { fontSize: 16, fontWeight: '700', color: C.text },
  iconBtn: { width: 44, height: 44, borderRadius: 10, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: C.border2 },
  statusText: { fontSize: 11, color: C.muted },
  conn: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  connDot: { width: 8, height: 8, borderRadius: 4 },
  connText: { fontSize: 11, fontWeight: '600', letterSpacing: 0.4, color: C.muted },
  btn: { height: 44, paddingHorizontal: 14, borderRadius: 10, borderWidth: 1, borderColor: C.border2, justifyContent: 'center' },
  btnPrimary: { backgroundColor: C.accentFill, borderColor: C.accentFill, alignSelf: 'flex-start' },
  btnText: { fontSize: 13, fontWeight: '600', color: C.text },

  nav: { flexGrow: 0, backgroundColor: C.band, borderRightWidth: 1, borderRightColor: C.line },
  navGroup: { marginTop: 8, marginBottom: 4, marginLeft: 8, fontSize: 10, fontWeight: '700', letterSpacing: 0.6, color: C.faint },
  navItem: { height: 38, paddingHorizontal: 12, borderRadius: 9, justifyContent: 'center' },
  navOn: { backgroundColor: C.track },
  navText: { fontSize: 13, fontWeight: '600', color: C.muted },

  content: { paddingLeft: 20, paddingTop: 14, paddingBottom: 24 },
  title: { fontSize: 18, fontWeight: '700', color: C.text },
  bts: { fontSize: 10, fontWeight: '600', letterSpacing: 0.4, color: C.faint },
  hint: { fontSize: 12, lineHeight: 17, color: C.muted, maxWidth: 560 },
  note: { fontSize: 11, color: C.accent },
  help: { fontSize: 11, lineHeight: 16, color: C.muted, maxWidth: 600 },
  errBox: { gap: 10, padding: 12, borderRadius: 10, backgroundColor: C.panel },
  errText: { fontSize: 12, color: C.warn },

  choices: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 20, rowGap: 12 },
  segLabel: { fontSize: 10, fontWeight: '600', letterSpacing: 0.4, color: C.muted },
  seg: { flexDirection: 'row', gap: 2, padding: 2, borderRadius: 10, backgroundColor: C.control, alignSelf: 'flex-start' },
  segBtn: { minWidth: 56, height: 40, paddingHorizontal: 12, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  segOn: { backgroundColor: C.accentFill },
  segText: { fontSize: 12, fontWeight: '600', color: C.text },
  colorBtn: { height: 44, minWidth: 92, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, borderColor: C.border, backgroundColor: C.control, flexDirection: 'row', alignItems: 'center', gap: 8 },
  colorDot: { width: 12, height: 12, borderRadius: 6 },

  knobs: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 6, rowGap: 6 },
  bands: { flexDirection: 'row', gap: 4, alignItems: 'flex-end' },
  rows: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, rowGap: 6 },
  row: { width: 300, height: 46, flexDirection: 'row', alignItems: 'center', gap: 4, paddingLeft: 12, paddingRight: 4, borderRadius: 10, backgroundColor: C.panel },
  rowLabel: { flex: 1, fontSize: 11, fontWeight: '600', letterSpacing: 0.3, color: C.muted },
  rowValue: { width: 64, alignItems: 'center' },
  stepBtn: { width: 40, height: 40, borderRadius: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: C.control },
  stepText: { fontSize: 18, fontWeight: '600', color: C.text },

  prefBlock: { gap: 8, padding: 14, borderRadius: 12, backgroundColor: C.panel, maxWidth: 600 },
  prefTitle: { fontSize: 14, fontWeight: '700', color: C.text },
  table: { borderRadius: 12, backgroundColor: C.panel, maxWidth: 600 },
  tRow: { flexDirection: 'row', paddingHorizontal: 14, paddingVertical: 10, gap: 12 },
  tLine: { borderTopWidth: 1, borderTopColor: C.line },
  tKey: { width: 150, fontSize: 12, color: C.muted },
  tVal: { flex: 1, fontSize: 12, fontWeight: '600', color: C.text },
});
