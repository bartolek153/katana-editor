/**
 * Configurações → Backup: guarda num arquivo os 4 canais + as configurações globais do amp, restaura,
 * compartilha e importa. Antes de restaurar faz um backup automático do estado atual (dá para voltar).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { AmpBackup, readBackup, writeBackupSystem } from '../amp/backup';
import { BackupEntry, deleteBackup, importBackup, listBackups, saveBackup, shareBackup } from '../amp/backupStore';
import { useKatana } from '../amp/state';
import { describeIdentity } from '../amp/systemModel';
import { SystemState } from '../amp/system';
import { PATCH_BLOCKS } from '../amp/patch';
import { C } from '../ui/theme';

type Katana = ReturnType<typeof useKatana>;
type Busy = { text: string; done: number; total: number } | null;

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function when(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function BackupPage({ k, sys }: { k: Katana; sys: SystemState }) {
  const [list, setList] = useState<BackupEntry[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [note, setNote] = useState<string | null>(null);
  const running = useRef(false);
  const online = k.status === 'ready' && k.link === 'ok';
  const model = () => describeIdentity(k.ampRef.current?.identityReply ?? null)?.model ?? null;

  const refresh = useCallback(() => {
    try {
      setList(listBackups());
    } catch (e) {
      setNote('Não consegui ler os backups: ' + msg(e));
    }
  }, []);
  useEffect(refresh, [refresh]);

  const run = async (text: string, total: number, job: (step: (d: number) => void) => Promise<string | void>) => {
    if (running.current) return;
    running.current = true;
    setNote(null);
    setBusy({ text, done: 0, total });
    try {
      const r = await job((d) => setBusy({ text, done: d, total }));
      if (r) setNote(r);
    } catch (e) {
      setNote('Erro: ' + msg(e));
    } finally {
      running.current = false;
      setBusy(null);
      refresh();
    }
  };

  const snapshot = async (step: (d: number) => void, offset = 0): Promise<AmpBackup> => {
    const amp = k.ampRef.current;
    if (!amp) throw new Error('amp desconectado');
    return readBackup(amp, model(), (d) => step(offset + d));
  };
  const READ_TOTAL = 4 * PATCH_BLOCKS.length + 18;

  const doBackup = () =>
    run('Lendo os canais e as configurações…', READ_TOTAL, async (step) => {
      const b = await snapshot(step);
      const name = saveBackup(b);
      setOpen(name);
      return `Backup guardado: ${b.channels.map((c) => `${c.label} “${c.name}”`).join(', ')}`;
    });

  const restore = (e: BackupEntry, what: 'channels' | 'system') => {
    const b = e.backup;
    const other = b.model && model() && b.model !== model() ? `\n\nAtenção: o backup é de um ${b.model} e este amp é ${model()}.` : '';
    const body =
      what === 'channels'
        ? `Grava nos canais do amp:\n${b.channels.map((c) => `${c.label} ← “${c.name}”`).join('\n')}\n\nO que está neles agora será substituído.`
        : 'Substitui as configurações globais do amp (LINE OUT, GLOBAL EQ, USB, POWER AMP IN, MIDI).';
    Alert.alert(
      what === 'channels' ? 'Restaurar os canais?' : 'Restaurar as configurações?',
      body + other + '\n\nAntes, o app guarda um backup do estado atual.',
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Restaurar',
          style: 'destructive',
          onPress: () => {
            const writeTotal = what === 'channels' ? b.channels.length * (PATCH_BLOCKS.length + 1) : b.system.length;
            run('Guardando o estado atual e restaurando…', READ_TOTAL + writeTotal, async (step) => {
              saveBackup(await snapshot(step));
              let done = READ_TOTAL;
              if (what === 'system') {
                const amp = k.ampRef.current;
                if (!amp) throw new Error('amp desconectado');
                await writeBackupSystem(amp, b, (d) => step(done + d));
                sys.reload();
                return 'Configurações restauradas.';
              }
              const failed: string[] = [];
              for (const c of b.channels) {
                try {
                  await k.actions.loadDump(c.dump, (d) => step(done + d));
                  const r = await k.actions.savePatch(c.patch, c.name);
                  if (!r.verified) failed.push(`${c.label} (conferência falhou)`);
                } catch (err) {
                  failed.push(`${c.label} (${msg(err)})`);
                }
                done += PATCH_BLOCKS.length + 1;
                step(done);
              }
              return failed.length ? `Restaurado, com problemas em: ${failed.join(', ')}` : 'Os 4 canais foram restaurados.';
            });
          },
        },
      ],
    );
  };

  const remove = (e: BackupEntry) =>
    Alert.alert('Apagar backup?', `${when(e.backup.createdAt)} (só o arquivo do celular)`, [
      { text: 'Cancelar', style: 'cancel' },
      {
        text: 'Apagar',
        style: 'destructive',
        onPress: () => {
          deleteBackup(e.file);
          refresh();
        },
      },
    ]);

  return (
    <View style={{ gap: 14 }}>
      <View style={{ gap: 3 }}>
        <Text style={styles.title}>Backup do amp</Text>
        <Text style={styles.hint}>
          Guarda num arquivo os 4 canais (A: CH1/CH2, B: CH1/CH2) e as configurações globais. Fica no celular; use
          Compartilhar para mandar para o Drive ou o computador.
        </Text>
      </View>
      <View style={styles.row}>
        <Btn label="Fazer backup agora" primary onPress={doBackup} disabled={!online || !!busy} />
        <Btn
          label="Importar arquivo…"
          disabled={!!busy}
          onPress={() =>
            importBackup()
              .then((r) => {
                if (!r) return;
                setOpen(r.file);
                setNote(`Importado: ${when(r.backup.createdAt)}`);
                refresh();
              })
              .catch((e) => setNote('Importar: ' + msg(e)))
          }
        />
        {!online && <Text style={styles.hint}>Conecte o amp para fazer ou restaurar backups.</Text>}
      </View>
      {busy && (
        <View style={{ gap: 6 }}>
          <Text style={styles.text}>{busy.text}</Text>
          <View style={styles.track}>
            <View style={[styles.fill, { width: `${Math.min(100, (busy.done / Math.max(1, busy.total)) * 100)}%` }]} />
          </View>
        </View>
      )}
      {!!note && <Text style={[styles.text, note.startsWith('Erro') && { color: '#F85149' }]}>{note}</Text>}
      {list.length === 0 ? (
        <Text style={styles.hint}>Nenhum backup ainda.</Text>
      ) : (
        list.map((e) => {
          const on = open === e.file;
          return (
            <Pressable key={e.file} onPress={() => setOpen(on ? null : e.file)} style={[styles.card, on && styles.cardOn]}>
              <View style={styles.row}>
                <Text style={[styles.text, { fontWeight: '700', flex: 1 }]}>{when(e.backup.createdAt)}</Text>
                <Text style={styles.hint}>{e.backup.model ?? ''}</Text>
              </View>
              <Text style={styles.hint} numberOfLines={on ? undefined : 1}>
                {e.backup.channels.map((c) => `${c.label} “${c.name}”`).join(' · ')}
              </Text>
              {on && (
                <View style={[styles.row, { flexWrap: 'wrap', marginTop: 6 }]}>
                  <Btn label="Restaurar canais" onPress={() => restore(e, 'channels')} disabled={!online || !!busy} />
                  <Btn label="Restaurar configurações" onPress={() => restore(e, 'system')} disabled={!online || !!busy} />
                  <Btn
                    label="Compartilhar…"
                    onPress={() => {
                      try {
                        shareBackup(e.file);
                      } catch (err) {
                        setNote('Compartilhar: ' + msg(err));
                      }
                    }}
                  />
                  <Btn label="Apagar" danger onPress={() => remove(e)} disabled={!!busy} />
                </View>
              )}
            </Pressable>
          );
        })
      )}
    </View>
  );
}

function Btn({ label, onPress, disabled, primary, danger }: { label: string; onPress: () => void; disabled?: boolean; primary?: boolean; danger?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      style={[styles.btn, primary && { backgroundColor: C.accentFill }, disabled && { opacity: 0.4 }]}
    >
      <Text style={[styles.btnText, primary && { color: '#fff' }, danger && { color: '#F85149' }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  title: { color: C.text, fontSize: 18, fontWeight: '700' },
  hint: { color: C.faint, fontSize: 12, lineHeight: 17 },
  text: { color: C.text, fontSize: 13, lineHeight: 18 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  btn: { height: 34, paddingHorizontal: 12, borderRadius: 8, justifyContent: 'center', backgroundColor: C.control },
  btnText: { color: C.text, fontSize: 13, fontWeight: '600' },
  track: { height: 6, borderRadius: 3, backgroundColor: C.track, overflow: 'hidden' },
  fill: { height: 6, backgroundColor: C.accentFill },
  card: { padding: 12, borderRadius: 10, backgroundColor: C.card, gap: 3 },
  cardOn: { borderWidth: 1, borderColor: C.accentFill },
});
