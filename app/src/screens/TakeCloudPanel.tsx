/**
 * Studio → tomada → Nuvem (janela): "Enviar para a nuvem" (M4A + vídeo, com progresso; erro visível e "Tentar de
 * novo") e, se a tomada enviada tem vídeo, "Publicar no Instagram" (legenda gerada pelo modelo do servidor,
 * editável até 2200; agora ou agendado na hora local do aparelho). A lista de posts fica em Configurações → Nuvem.
 */
import { useEffect, useState } from 'react';
import { ScrollView, Text, TextInput, View } from 'react-native';
import { KatanaUsb, RecordingFile } from '../../modules/katana-usb';
import { describeError } from '../cloud/client';
import { PHASE_LABEL, clearTakeError, cloudIdOf, sendTake, useCloudTakes } from '../cloud/cloudTakes';
import { scheduleDate, scheduleProblem, suggestedSlot, toLocalIso, STATUS_LABEL, postWhen } from '../cloud/posts';
import { cloud, useCloudStatus } from '../cloud/session';
import { LIMITS, Post } from '../cloud/types';
import { PlayAlong, TakeMeta } from '../player/usePlayAlong';
import { C } from '../ui/theme';
import { Btn, Seg2, cs, ProgressBar } from './cloudUi';

export function TakeCloudPanel({ take, title, meta, pa }: { take: RecordingFile; title: string; meta?: TakeMeta; pa: PlayAlong }) {
  const st = useCloudStatus();
  const ct = useCloudTakes();
  const id = cloudIdOf(take);
  const entry = ct.saved.takes[id] ?? null;
  const job = ct.jobs[id] ?? null;

  if (st.phase !== 'signedIn') {
    return (
      <Text style={cs.hint}>
        {st.phase === 'unavailable'
          ? 'Este APK não tem os módulos da nuvem: recompile o app.'
          : 'Para guardar tomadas na nuvem e publicar no Instagram, entre em Configurações (engrenagem) → Nuvem.'}
      </Text>
    );
  }

  const send = () =>
    sendTake(take, title, {
      exportM4a: async () => {
        if (meta?.canMix) {
          try {
            return (await pa.exportTake(take, { content: 'mix', musicGain: 0.5, format: 'm4a' })).path;
          } catch (e) {
            console.log('[nuvem] mix com a música indisponível, vai só a guitarra:', describeError(e));
          }
        }
        return (await pa.exportTake(take, { content: 'guitar', musicGain: 0, format: 'm4a' })).path;
      },
      readSync: async () => (KatanaUsb && take.syncPath ? JSON.parse(await KatanaUsb.readSyncFile(take.syncPath)) : null),
    });

  const hasVideo = !!take.videoPath;
  return (
    <ScrollView style={{ maxHeight: 300 }} contentContainerStyle={{ gap: 12 }}>
      <View style={{ gap: 6 }}>
        <Text style={cs.blockTitle}>Guardar na nuvem</Text>
        {entry ? (
          <Text style={cs.ok}>
            ☁ Na nuvem desde {new Date(entry.at).toLocaleDateString()} {new Date(entry.at).toLocaleTimeString().slice(0, 5)} ·{' '}
            {entry.hasVideo ? 'áudio (M4A) + vídeo' : 'áudio (M4A)'}
          </Text>
        ) : (
          <Text style={cs.hint}>
            Sobe o áudio em M4A ({meta?.canMix ? 'guitarra + música, música a 50 %' : 'só a guitarra'}){hasVideo ? ' e o vídeo da tomada' : ''}, com o
            timbre e os dados da música (sem BPM). O WAV continua só no celular.
          </Text>
        )}
        {job && job.phase !== 'error' && (
          <View style={{ gap: 4 }}>
            <Text style={cs.hint}>
              {PHASE_LABEL[job.phase]}
              {job.phase === 'upload' ? ` ${Math.round(job.fraction * 100)} %` : ''}
            </Text>
            <ProgressBar fraction={job.phase === 'export' ? 0 : job.phase === 'register' ? 0.02 : job.fraction} />
          </View>
        )}
        {job?.phase === 'error' && <Text style={cs.err}>Não deu: {job.message}</Text>}
        {!entry && (
          <View style={cs.row}>
            <Btn
              label={job?.phase === 'error' ? 'Tentar de novo' : 'Enviar para a nuvem'}
              primary
              onPress={() => {
                clearTakeError(take);
                send();
              }}
              busy={!!job && job.phase !== 'error'}
            />
          </View>
        )}
      </View>
      {entry && (entry.hasVideo ? <InstagramSection takeId={id} /> : (
        <Text style={cs.small}>Publicar no Instagram precisa de vídeo: grave a tomada com a câmera ligada.</Text>
      ))}
    </ScrollView>
  );
}

function InstagramSection({ takeId }: { takeId: string }) {
  const [caption, setCaption] = useState<string | null>(null);
  const [capErr, setCapErr] = useState<string | null>(null);
  const [mode, setMode] = useState<'now' | 'schedule'>('now');
  const [slot, setSlot] = useState(() => suggestedSlot(new Date()));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [post, setPost] = useState<Post | null>(null);

  const loadCaption = async () => {
    setCapErr(null);
    try {
      setCaption((await cloud.previewCaption(takeId)).slice(0, LIMITS.caption));
    } catch (e) {
      setCapErr(describeError(e));
      setCaption((c) => c ?? '');
    }
  };
  useEffect(() => {
    loadCaption();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [takeId]);

  const when = scheduleDate(new Date(), slot.dayOffset, slot.hour, slot.minute);
  const schedErr = mode === 'schedule' ? scheduleProblem(when, new Date()) : null;
  const step = (field: 'dayOffset' | 'hour' | 'minute', d: number) =>
    setSlot((s) => {
      const n = { ...s };
      if (field === 'dayOffset') n.dayOffset = Math.max(0, Math.min(75, s.dayOffset + d));
      if (field === 'hour') n.hour = (s.hour + d + 24) % 24;
      if (field === 'minute') n.minute = (s.minute + d + 60) % 60;
      return n;
    });

  const publish = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const p = await cloud.createPost({
        takeId,
        ...(caption?.trim() ? { caption: caption.slice(0, LIMITS.caption) } : {}),
        ...(mode === 'schedule' ? { publishAt: toLocalIso(when) } : {}),
      });
      setPost(p);
      setMsg({
        ok: true,
        text: p.status === 'scheduled' ? `Agendado para ${postWhen(p)}. Acompanhe em Configurações → Nuvem.` : 'Na fila: o Instagram leva alguns minutos para processar o vídeo.',
      });
    } catch (e) {
      setMsg({ ok: false, text: describeError(e) });
    } finally {
      setBusy(false);
    }
  };

  const refresh = async () => {
    if (!post) return;
    try {
      setPost(await cloud.listPosts().then((l) => l.find((x) => x.id === post.id) ?? post));
    } catch (e) {
      setMsg({ ok: false, text: describeError(e) });
    }
  };

  const dayLabel = slot.dayOffset === 0 ? 'Hoje' : slot.dayOffset === 1 ? 'Amanhã' : `${String(when.getDate()).padStart(2, '0')}/${String(when.getMonth() + 1).padStart(2, '0')}`;
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    <View style={{ gap: 8 }}>
      <Text style={cs.blockTitle}>Publicar no Instagram (Reel)</Text>
      <View style={[cs.row, { justifyContent: 'space-between' }]}>
        <Text style={cs.label}>LEGENDA ({caption?.length ?? 0}/{LIMITS.caption})</Text>
        <Btn label="Gerar de novo" small onPress={loadCaption} />
      </View>
      <TextInput
        value={caption ?? ''}
        onChangeText={(t) => setCaption(t.slice(0, LIMITS.caption))}
        maxLength={LIMITS.caption}
        multiline
        editable={caption != null}
        placeholder={caption == null ? 'Gerando a legenda…' : 'Vazio = legenda do modelo do servidor'}
        placeholderTextColor={C.faint}
        style={[cs.input, cs.inputMulti]}
        accessibilityLabel="Legenda do post"
      />
      {!!capErr && <Text style={cs.warn}>Legenda automática indisponível: {capErr}</Text>}
      <Seg2 options={[['now', 'PUBLICAR AGORA'], ['schedule', 'AGENDAR']]} value={mode} onPick={setMode} />
      {mode === 'schedule' && (
        <View style={[cs.row, { gap: 14 }]}>
          <Stepper label="DIA" value={dayLabel} onMinus={() => step('dayOffset', -1)} onPlus={() => step('dayOffset', 1)} />
          <Stepper label="HORA" value={pad(slot.hour)} onMinus={() => step('hour', -1)} onPlus={() => step('hour', 1)} />
          <Stepper label="MIN" value={pad(slot.minute)} onMinus={() => step('minute', -5)} onPlus={() => step('minute', 5)} />
          <Text style={cs.small}>hora deste celular</Text>
        </View>
      )}
      <View style={cs.row}>
        <Btn label={mode === 'now' ? 'Publicar agora' : 'Agendar'} primary onPress={publish} busy={busy} disabled={caption == null || !!schedErr || !!post} />
        {post && <Btn label="Ver estado" small onPress={refresh} />}
        <Text style={schedErr ? cs.warn : msg ? (msg.ok ? cs.ok : cs.err) : cs.small} numberOfLines={2}>
          {schedErr ?? (post ? `${STATUS_LABEL[post.status]}${post.error ? `: ${post.error}` : ''} · ${msg?.text ?? ''}` : msg?.text ?? '')}
        </Text>
      </View>
    </View>
  );
}

function Stepper({ label, value, onMinus, onPlus }: { label: string; value: string; onMinus: () => void; onPlus: () => void }) {
  return (
    <View style={{ gap: 4 }}>
      <Text style={cs.label}>{label}</Text>
      <View style={[cs.row, { gap: 4, flexWrap: 'nowrap' }]}>
        <Btn label="−" small onPress={onMinus} />
        <Text style={{ minWidth: 56, textAlign: 'center', color: C.text, fontSize: 14, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{value}</Text>
        <Btn label="+" small onPress={onPlus} />
      </View>
    </View>
  );
}
