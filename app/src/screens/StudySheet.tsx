/**
 * Ferramentas de estudo com a música (Studio → "Estudo"): clique com BPM detectado sozinho, treino de
 * velocidade no loop A–B e o timbre lembrado por música.
 *
 * useStudy: ao carregar uma música, põe o timbre dela no amp (som atual, sem gravar em canal) e, se ela
 * ainda não tem BPM, analisa o andamento (Tempo.kt) e guarda BPM + batida na música.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { KatanaPlayer, PLAYER_RATE } from '../../modules/katana-player';
import { dumpName } from '../amp/patch';
import { MusicStore } from '../player/musicStore';
import { DEFAULT_TRAINER, TrainerCfg, cleanTrainer, isLoopWrap, trainerSpeed } from '../player/trainer';
import { AmpAccess } from '../player/usePlayAlong';
import { Player } from '../player/usePlayer';
import { C } from '../ui/theme';

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Música cujo timbre já foi aplicado (módulo: o Studio remonta ao trocar de aba e não deve reaplicar). */
let appliedTimbreFor: string | null = null;
const analyzed = new Set<string>();

export function useStudy(p: Player, music: MusicStore, amp: AmpAccess, setNote: (s: string | null) => void) {
  const [analyzing, setAnalyzing] = useState(false);
  const song = p.song ? music.lib.songs.find((s) => s.id === p.song!.id) ?? p.song : null;
  const loaded = !!p.state?.loaded;

  const detect = useCallback(async () => {
    if (!song || !KatanaPlayer) return;
    setAnalyzing(true);
    try {
      const t = await KatanaPlayer.analyzeTempo(song.file);
      if (!t) {
        setNote('Não achei um pulso claro nesta música; ajuste o BPM à mão.');
        return;
      }
      const bpm = Math.round(t.bpm * 10) / 10;
      const beatFrame = Math.round(t.beatFrame);
      p.setClick({ bpm, beatFrame });
      music.update(song.id, { bpm, beatFrame, tempoRange: { min: t.minBpm, max: t.maxBpm } });
      const varies = t.maxBpm / t.minBpm > 1.03;
      setNote(
        `Andamento: ${bpm} BPM` +
          (varies ? ` (a música muda: ${Math.round(t.minBpm)}–${Math.round(t.maxBpm)} BPM; o clique segue o trecho principal)` : ''),
      );
    } catch (e) {
      setNote('Andamento: ' + msg(e));
    } finally {
      setAnalyzing(false);
    }
  }, [song, p, music, setNote]);

  // música nova carregada: timbre lembrado → amp; sem BPM → analisa
  useEffect(() => {
    if (!song || !loaded) return;
    if (song.timbre && amp && appliedTimbreFor !== song.id) {
      appliedTimbreFor = song.id;
      amp
        .loadDump(song.timbre.dump)
        .then(() => setNote(`Timbre "${song.timbre!.name}" da música carregado no amp (não salvo em canal)`))
        .catch((e) => setNote('Timbre da música: ' + msg(e)));
    }
    if (song.bpm == null && !song.tempoRange && !analyzed.has(song.id)) {
      analyzed.add(song.id);
      detect();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [song?.id, loaded, !!amp]);

  const saveTimbre = useCallback(async () => {
    if (!song) return;
    try {
      if (!amp) throw new Error('amp desconectado');
      const dump = await amp.readCurrent();
      music.update(song.id, { timbre: { name: dumpName(dump), dump } });
      appliedTimbreFor = song.id;
      setNote(`Timbre "${dumpName(dump)}" guardado em "${song.title}"`);
    } catch (e) {
      setNote('Timbre: ' + msg(e));
    }
  }, [song, amp, music, setNote]);

  const forgetTimbre = useCallback(() => {
    if (song) music.update(song.id, { timbre: null });
  }, [song, music]);

  /** Corta a música atual no trecho [a, b) e carrega o corte (a original continua na lista). */
  const [trimming, setTrimming] = useState(false);
  const trim = useCallback(
    async (a: number, b: number) => {
      if (!song) return;
      setTrimming(true);
      try {
        const s = await music.trim(song.id, a, b);
        await p.load(s);
        setNote(`Corte criado: "${s.title}". A música inteira continua em Músicas.`);
      } catch (e) {
        setNote('Cortar: ' + msg(e));
      } finally {
        setTrimming(false);
      }
    },
    [song, music, p, setNote],
  );

  return { song, analyzing, detect, saveTimbre, forgetTimbre, trim, trimming };
}

export type Study = ReturnType<typeof useStudy>;

/** Treino de velocidade: escuta as voltas do loop e sobe a velocidade. */
export function useSpeedTrainer(p: Player) {
  const [cfg, setCfg] = useState<TrainerCfg>(DEFAULT_TRAINER);
  const [active, setActive] = useState(false);
  const [passes, setPasses] = useState(0);
  const live = useRef({ cfg, active, passes: 0, prev: -1, p });
  live.current.cfg = cfg;
  live.current.active = active;
  live.current.p = p;

  useEffect(() => {
    const P = KatanaPlayer;
    if (!P || !active) return;
    const sub = P.addListener('onPosition', (e) => {
      const L = live.current;
      const loop = L.p.state?.loop;
      if (!loop?.enabled || !e.playing) {
        L.prev = e.frame;
        return;
      }
      if (L.prev >= 0 && isLoopWrap(L.prev, e.frame, loop)) {
        L.passes++;
        setPasses(L.passes);
        const next = trainerSpeed(L.cfg, L.passes);
        if (Math.round((L.p.state?.speed ?? 1) * 100) !== next) L.p.setSpeed(next);
      }
      L.prev = e.frame;
    });
    return () => sub.remove();
  }, [active]);

  const start = useCallback(() => {
    const loop = p.state?.loop;
    if (!loop || loop.b - loop.a < PLAYER_RATE / 2) return false;
    live.current.passes = 0;
    live.current.prev = -1;
    setPasses(0);
    p.setLoop(true, loop.a, loop.b);
    p.setSpeed(cfg.start);
    KatanaPlayer?.seek(loop.a);
    setActive(true);
    return true;
  }, [p, cfg.start]);

  const stop = useCallback(() => setActive(false), []);
  const speedNow = trainerSpeed(cfg, passes);
  return { cfg, setCfg: (c: TrainerCfg) => setCfg(cleanTrainer(c)), active, passes, speedNow, start, stop };
}

export type SpeedTrainer = ReturnType<typeof useSpeedTrainer>;

// ---------------------------------------------------------------- janela

export function StudyPanel({ p, study, trainer, canTimbre }: { p: Player; study: Study; trainer: SpeedTrainer; canTimbre: boolean }) {
  const s = study.song;
  const loop = p.state?.loop;
  const hasLoop = !!loop && loop.b - loop.a >= PLAYER_RATE / 2;
  const c = trainer.cfg;
  const setC = (k: keyof TrainerCfg, d: number) => trainer.setCfg({ ...c, [k]: c[k] + d });
  const dur = p.state?.durationFrames ?? 0;
  const range = s?.tempoRange && s.tempoRange.max / s.tempoRange.min > 1.03 ? s.tempoRange : null;
  if (!s) return <Text style={styles.hint}>Escolha uma música em Músicas.</Text>;
  return (
    <View style={{ gap: 14 }}>
      <Section title="Clique">
        <View style={styles.row}>
          <Step label="−" onPress={() => p.setClick({ bpm: Math.max(30, Math.round(p.click.bpm - 1)) })} />
          <Text style={styles.big}>{p.click.bpm} BPM</Text>
          <Step label="+" onPress={() => p.setClick({ bpm: Math.min(300, Math.round(p.click.bpm + 1)) })} />
          <Btn label={study.analyzing ? 'Analisando…' : 'Detectar BPM'} onPress={study.detect} disabled={study.analyzing} />
          <Btn
            label="Batida 1 aqui"
            onPress={() => {
              const f = Math.round(KatanaPlayer?.getClock().frame ?? 0);
              p.setClick({ beatFrame: f });
            }}
          />
          <Btn label={p.click.enabled ? 'Clique ligado' : 'Clique desligado'} on={p.click.enabled} onPress={() => p.setClick({ enabled: !p.click.enabled })} />
        </View>
        <Text style={styles.hint}>
          {range
            ? `A música muda de andamento (${Math.round(range.min)}–${Math.round(range.max)} BPM): o clique segue o trecho principal.`
            : '"Batida 1 aqui" marca a posição atual da música como o 1º tempo do compasso.'}
        </Text>
      </Section>

      <Section title="Treino de velocidade">
        {!hasLoop ? (
          <Text style={styles.hint}>Marque um trecho com A e B na faixa da música; o treino toca esse trecho em loop.</Text>
        ) : (
          <>
            <View style={[styles.row, { flexWrap: 'wrap' }]}>
              <Param label="começa" value={`${c.start} %`} onMinus={() => setC('start', -5)} onPlus={() => setC('start', 5)} />
              <Param label="meta" value={`${c.target} %`} onMinus={() => setC('target', -5)} onPlus={() => setC('target', 5)} />
              <Param label="passo" value={`+${c.step} %`} onMinus={() => setC('step', -1)} onPlus={() => setC('step', 1)} />
              <Param label="a cada" value={`${c.every} volta${c.every > 1 ? 's' : ''}`} onMinus={() => setC('every', -1)} onPlus={() => setC('every', 1)} />
            </View>
            <View style={styles.row}>
              <Btn label={trainer.active ? 'Parar treino' : 'Começar treino'} on={!trainer.active} onPress={trainer.active ? trainer.stop : () => trainer.start() && p.play()} />
              {trainer.active && (
                <Text style={styles.text}>
                  volta {trainer.passes + 1} · {Math.round((p.state?.speed ?? 1) * 100)} %{trainer.speedNow >= c.target ? ' (meta)' : ''}
                </Text>
              )}
            </View>
          </>
        )}
      </Section>

      <Section title="Cortar a música">
        <Text style={styles.hint}>
          Marque A e B na faixa da música (toque na forma de onda para ir ao ponto, depois A ou B). O corte vira uma música
          nova; a inteira continua na lista (as tomadas antigas dependem dela).
        </Text>
        {hasLoop && loop ? (
          <View style={[styles.row, { flexWrap: 'wrap' }]}>
            <Btn label={`Só A–B (${clock(loop.a)}–${clock(loop.b)})`} onPress={() => confirmTrim(study, loop.a, loop.b)} disabled={study.trimming} />
            <Btn label={`Tirar o começo (de ${clock(loop.a)})`} onPress={() => confirmTrim(study, loop.a, dur)} disabled={study.trimming || loop.a < PLAYER_RATE / 2} />
            <Btn label={`Tirar o fim (até ${clock(loop.b)})`} onPress={() => confirmTrim(study, 0, loop.b)} disabled={study.trimming || dur - loop.b < PLAYER_RATE / 2} />
            {study.trimming && <Text style={styles.hint}>Cortando…</Text>}
          </View>
        ) : (
          <Text style={styles.text}>Nenhum trecho A–B marcado ainda.</Text>
        )}
      </Section>

      <Section title="Timbre da música">
        <Text style={styles.text}>
          {s.timbre ? `“${s.timbre.name}” — vai para o amp ao carregar esta música.` : 'Nenhum. Guarde o som atual do amp para ele voltar sempre com esta música.'}
        </Text>
        <View style={styles.row}>
          <Btn label={s.timbre ? 'Trocar pelo som atual' : 'Guardar o som atual'} onPress={study.saveTimbre} disabled={!canTimbre} />
          {s.timbre && <Btn label="Esquecer" onPress={study.forgetTimbre} />}
          {!canTimbre && <Text style={styles.hint}>Conecte o amp.</Text>}
        </View>
      </Section>
    </View>
  );
}

const clock = (f: number) => {
  const s = Math.round(f / PLAYER_RATE);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

function confirmTrim(study: Study, a: number, b: number) {
  Alert.alert('Cortar a música?', `Cria uma música nova só com ${clock(a)}–${clock(b)} e carrega ela. A original não muda.`, [
    { text: 'Cancelar', style: 'cancel' },
    { text: 'Cortar', onPress: () => study.trim(a, b) },
  ]);
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View style={{ gap: 6 }}>
      <Text style={styles.title}>{title}</Text>
      {children}
    </View>
  );
}

function Param({ label, value, onMinus, onPlus }: { label: string; value: string; onMinus: () => void; onPlus: () => void }) {
  return (
    <View style={styles.param}>
      <Step label="−" onPress={onMinus} />
      <View style={{ alignItems: 'center', minWidth: 70 }}>
        <Text style={styles.hint}>{label}</Text>
        <Text style={styles.text}>{value}</Text>
      </View>
      <Step label="+" onPress={onPlus} />
    </View>
  );
}

function Step({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={styles.step} accessibilityRole="button">
      <Text style={styles.stepText}>{label}</Text>
    </Pressable>
  );
}

function Btn({ label, onPress, disabled, on }: { label: string; onPress: () => void; disabled?: boolean; on?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" style={[styles.btn, on && { backgroundColor: C.accentFill }, disabled && { opacity: 0.4 }]}>
      <Text style={[styles.btnText, on && { color: '#fff' }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  title: { color: C.text, fontSize: 14, fontWeight: '700' },
  hint: { color: C.faint, fontSize: 12, lineHeight: 17 },
  text: { color: C.text, fontSize: 13 },
  big: { color: C.accent, fontSize: 16, fontWeight: '700', minWidth: 86, textAlign: 'center', fontVariant: ['tabular-nums'] },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  param: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingRight: 6, borderRadius: 8, backgroundColor: C.card },
  step: { width: 32, height: 32, borderRadius: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: C.control },
  stepText: { color: C.text, fontSize: 16, fontWeight: '700' },
  btn: { height: 32, paddingHorizontal: 10, borderRadius: 8, justifyContent: 'center', backgroundColor: C.control },
  btnText: { color: C.text, fontSize: 12, fontWeight: '600' },
});
