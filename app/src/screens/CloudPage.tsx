/**
 * Configurações → Nuvem: endereços (URL da API, domínio do login do Cognito, client id do app), Entrar / Sair
 * deste aparelho, estado da sincronização dos presets e a lista de posts do Instagram (publicados, agendados —
 * dá para cancelar os agendados). Tudo opcional: sem nada configurado o app funciona igual, só local.
 */
import { useCallback, useEffect, useState } from 'react';
import { Alert, Linking, Text, TextStyle, View } from 'react-native';
import { isConfigured } from '../cloud/auth';
import { describeError } from '../cloud/client';
import { STATUS_LABEL, postWhen } from '../cloud/posts';
import { syncPending, syncPresets, usePresetSyncUi } from '../cloud/presetSyncService';
import { checkConnection, cloud, refreshStatus, signIn, signOut, useCloudStatus } from '../cloud/session';
import { REDIRECT_URI } from '../cloud/auth';
import type { Post } from '../cloud/types';
import { DEFAULT_CLOUD, type CloudPrefs } from '../prefs/model';
import { usePref } from '../prefs/store';
import { C } from '../ui/theme';
import { Block, Btn, CloudIcon, Field, cs } from './cloudUi';

const sameCloud = (a: CloudPrefs, b: CloudPrefs) => a.apiUrl === b.apiUrl && a.domain === b.domain && a.clientId === b.clientId;

export function CloudPage() {
  const [cfg, setCfg] = usePref('cloud');
  const [draft, setDraft] = useState(cfg);
  const st = useCloudStatus();
  const dirty = draft.apiUrl !== cfg.apiUrl || draft.domain !== cfg.domain || draft.clientId !== cfg.clientId;
  const saveCfg = async () => {
    const clean = { apiUrl: draft.apiUrl.trim(), domain: draft.domain.trim(), clientId: draft.clientId.trim() };
    setCfg(clean);
    setDraft(clean);
    await refreshStatus();
  };
  const signedIn = st.phase === 'signedIn';

  return (
    <View style={{ gap: 14 }}>
      <View style={{ gap: 3 }}>
        <Text style={cs.title}>Nuvem</Text>
        <Text style={cs.hint}>
          Opcional: presets iguais em todos os aparelhos, tomadas guardadas na nuvem, publicar no Instagram e reportar bugs.
          Sem nuvem o app funciona igual (tudo fica no celular).
        </Text>
      </View>

      {st.phase === 'unavailable' && (
        <Text style={cs.warn}>
          Este app instalado não tem os módulos da nuvem (login, cofre de senhas). É preciso recompilar o APK; o resto funciona
          normalmente.
        </Text>
      )}

      <Block index={0} title="Conta" text="Entrar acontece uma vez por aparelho: código por e-mail ou passkey, no navegador. Depois o app renova o acesso sozinho.">
        <AccountLine />
        <View style={cs.row}>
          {!signedIn && (
            <Btn
              label="Entrar"
              primary
              onPress={signIn}
              busy={st.phase === 'signingIn'}
              disabled={st.phase === 'off' || st.phase === 'unavailable' || dirty}
            />
          )}
          {signedIn && <TestButton />}
          {signedIn && (
            <Btn
              label="Sair deste aparelho"
              danger
              onPress={() =>
                Alert.alert('Sair deste aparelho?', 'O acesso deste celular é revogado. Os presets e tomadas daqui continuam no celular.', [
                  { text: 'Cancelar', style: 'cancel' },
                  {
                    text: 'Sair',
                    style: 'destructive',
                    onPress: async () => {
                      const r = await signOut();
                      if (!r.revoked) Alert.alert('Saiu', 'Os dados de acesso foram apagados, mas não deu para avisar o servidor (sem rede?).');
                    },
                  },
                ])
              }
            />
          )}
        </View>
        {dirty && <Text style={cs.small}>Salve os endereços antes de entrar.</Text>}
      </Block>

      {signedIn && <PresetSyncBlock />}
      {signedIn && <PostsBlock />}

      <Block
        index={3}
        title="Endereços"
        text={`Vêm da configuração na AWS: Function URL da API, domínio do Cognito e id do app client app. No Cognito, o app client precisa do retorno ${REDIRECT_URI}.`}
      >
        <Field label="URL DA API" value={draft.apiUrl} onChangeText={(v) => setDraft({ ...draft, apiUrl: v })} placeholder="https://xxxx.lambda-url.us-east-1.on.aws" keyboardType="url" />
        <Field label="DOMÍNIO DO LOGIN (COGNITO)" value={draft.domain} onChangeText={(v) => setDraft({ ...draft, domain: v })} placeholder="katana-prod-123.auth.us-east-1.amazoncognito.com" keyboardType="url" />
        <Field label="CLIENT ID DO APP" value={draft.clientId} onChangeText={(v) => setDraft({ ...draft, clientId: v })} placeholder="ex. 4abc123def…" />
        <View style={cs.row}>
          <Btn label="Salvar endereços" primary={dirty} onPress={saveCfg} disabled={!dirty} />
          {!dirty && !isConfigured(cfg) && <Text style={cs.small}>Nuvem desligada (campos vazios).</Text>}
          {dirty && <Btn label="Desfazer" onPress={() => setDraft(cfg)} />}
          {isConfigured(DEFAULT_CLOUD) && !sameCloud(draft, DEFAULT_CLOUD) && <Btn label="Usar o padrão" onPress={() => setDraft(DEFAULT_CLOUD)} />}
        </View>
        {signedIn && dirty && <Text style={cs.warn}>Mudar o domínio ou o client id desconecta este aparelho (vai precisar entrar de novo).</Text>}
      </Block>
    </View>
  );
}

function AccountLine() {
  const st = useCloudStatus();
  let text: string;
  let style: TextStyle = cs.hint;
  switch (st.phase) {
    case 'unavailable':
      text = 'Indisponível neste APK.';
      break;
    case 'off':
      text = 'Nuvem não configurada: preencha os endereços abaixo.';
      break;
    case 'signedOut':
      text = st.message ? `Desconectado. ${st.message}` : 'Desconectado.';
      break;
    case 'signingIn':
      text = 'Entrando… (termine o login no navegador)';
      break;
    case 'signedIn':
      text = `Conectado como ${st.email ?? st.username ?? st.sub ?? 'usuário'}`;
      style = cs.ok;
      break;
    case 'error':
      text = `Erro: ${st.message}`;
      style = cs.err;
      break;
  }
  return (
    <View style={[cs.row, { flexWrap: 'nowrap' }]}>
      <CloudIcon color={st.phase === 'signedIn' ? C.ok : st.phase === 'error' ? '#F85149' : C.faint} mark={st.phase === 'signedIn' ? 'ok' : st.phase === 'error' ? 'err' : 'off'} />
      <Text style={[style, { flex: 1 }]} numberOfLines={2}>{text}</Text>
    </View>
  );
}

function TestButton() {
  const [busy, setBusy] = useState(false);
  return (
    <Btn
      label="Testar conexão"
      busy={busy}
      onPress={async () => {
        setBusy(true);
        try {
          const who = await checkConnection();
          Alert.alert('Tudo certo', `A API respondeu (usuário ${who}).`);
        } catch (e) {
          Alert.alert('A API não respondeu', describeError(e));
        } finally {
          setBusy(false);
        }
      }}
    />
  );
}

function PresetSyncBlock() {
  const ui = usePresetSyncUi();
  const pending = syncPending();
  const text =
    ui.state === 'syncing'
      ? 'Sincronizando…'
      : ui.state === 'ok'
        ? `Sincronizado às ${new Date(ui.at).toLocaleTimeString().slice(0, 5)}${ui.note ? ` · ${ui.note}` : ''}`
        : ui.state === 'offline'
          ? `Sem conexão: ${ui.pending} mudança(s) esperando`
          : ui.state === 'error'
            ? `Erro: ${ui.message}`
            : 'Sincroniza ao abrir a aba Presets e depois de cada mudança.';
  return (
    <Block index={1} title="Presets" text="A biblioteca do celular continua valendo sem internet; as mudanças vão para a nuvem quando der. Se o mesmo preset mudar nos dois lugares, ficam os dois (o daqui ganha “(aqui)” no nome).">
      <Text style={ui.state === 'error' ? cs.err : cs.hint}>{text}</Text>
      <View style={cs.row}>
        <Btn label="Sincronizar agora" onPress={() => syncPresets()} busy={ui.state === 'syncing'} />
        {pending > 0 && ui.state !== 'syncing' && <Text style={cs.small}>{pending} pendente(s)</Text>}
      </View>
    </Block>
  );
}

/** Posts do Instagram (ficam aqui, com a conta: no Studio a lista de tomadas já é cheia). */
function PostsBlock() {
  const [posts, setPosts] = useState<Post[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(async () => {
    setBusy('list');
    setErr(null);
    try {
      setPosts(await cloud.listPosts());
    } catch (e) {
      setErr(describeError(e));
    } finally {
      setBusy(null);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  const cancel = (p: Post) =>
    Alert.alert('Cancelar o post agendado?', p.caption.split('\n')[0].slice(0, 80), [
      { text: 'Não', style: 'cancel' },
      {
        text: 'Cancelar post',
        style: 'destructive',
        onPress: async () => {
          setBusy(p.id);
          try {
            const np = await cloud.cancelPost(p.id);
            setPosts((l) => (l ?? []).map((x) => (x.id === p.id ? np : x)));
          } catch (e) {
            Alert.alert('Não deu para cancelar', describeError(e));
          } finally {
            setBusy(null);
          }
        },
      },
    ]);
  return (
    <Block index={2} title="Posts no Instagram" text="Publicados e agendados a partir das tomadas (Studio → tomada → Nuvem).">
      <View style={cs.row}>
        <Btn label="Atualizar" small onPress={load} busy={busy === 'list'} />
        {!!err && <Text style={cs.err}>{err}</Text>}
      </View>
      {posts && posts.length === 0 && <Text style={cs.small}>Nenhum post ainda.</Text>}
      {posts && posts.length > 0 && (
        <View style={cs.table}>
          {posts.map((p, i) => (
            <View key={p.id} style={[cs.tRow, i > 0 && cs.tLine, { alignItems: 'center' }]}>
              <View style={{ width: 96, gap: 2 }}>
                <Text style={[cs.tVal, { color: p.status === 'failed' ? '#F85149' : p.status === 'published' ? C.ok : C.text }]}>{STATUS_LABEL[p.status] ?? p.status}</Text>
                <Text style={cs.small}>{postWhen(p)}</Text>
              </View>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={cs.tVal} numberOfLines={1}>{p.caption.split('\n')[0] || '(sem legenda)'}</Text>
                {!!p.error && <Text style={cs.err} numberOfLines={2}>{p.error}</Text>}
              </View>
              {!!p.permalink && <Btn label="Abrir" small onPress={() => Linking.openURL(p.permalink!)} />}
              {p.status === 'scheduled' && <Btn label="Cancelar" small danger busy={busy === p.id} onPress={() => cancel(p)} />}
            </View>
          ))}
        </View>
      )}
    </Block>
  );
}
