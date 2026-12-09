/**
 * Configurações → Reportar bug / Sugerir ideia (atalho: segurar a engrenagem do topo). Vira uma issue pública no
 * GitHub; o log e o print vão para o S3 privado (a issue só leva o ID do reporte).
 * Fluxo: POST /v1/reports → PUT do print na URL assinada → POST /v1/reports/{id}/submit → número/link da issue.
 */
import { useMemo, useState } from 'react';
import { Image, Linking, Text, View } from 'react-native';
import { File, UploadType } from 'expo-file-system';
import { useKatana } from '../amp/state';
import { describeIdentity } from '../amp/systemModel';
import { CloudError, describeError } from '../cloud/client';
import { logRing } from '../cloud/logRing';
import { appInfo, deviceInfo } from '../cloud/native';
import { ReportDraft, buildReport, defaultsFor, draftProblem } from '../cloud/report';
import { dropScreenshot, lastScreenshot } from '../cloud/screenshot';
import { cloud, useCloudStatus } from '../cloud/session';
import { LIMITS, Report, ReportKind } from '../cloud/types';
import { Block, Btn, Check, Field, Seg2, cs } from './cloudUi';

type Katana = ReturnType<typeof useKatana>;
type Sent = { phase: 'idle' } | { phase: 'sending'; step: string } | { phase: 'done'; report: Report } | { phase: 'error'; message: string; reportId: string | null };

export function ReportPage({ k, onGoCloud }: { k: Katana; onGoCloud: () => void }) {
  const st = useCloudStatus();
  const [shot, setShot] = useState(lastScreenshot);
  const [d, setD] = useState<ReportDraft>(() => ({ kind: 'bug', title: '', description: '', ...defaultsFor('bug') }));
  const [sent, setSent] = useState<Sent>({ phase: 'idle' });
  const app = useMemo(appInfo, []);
  const dev = useMemo(deviceInfo, []);
  const id = k.kind === 'usb' ? describeIdentity(k.ampRef.current?.identityReply ?? null) : null;
  const amp = id ? { model: id.model, firmware: id.revision } : null;
  const setKind = (kind: ReportKind) => setD((x) => ({ ...x, kind, ...defaultsFor(kind) }));
  const problem = draftProblem(d);
  const signedIn = st.phase === 'signedIn';
  const busy = sent.phase === 'sending';

  const send = async () => {
    let reportId = sent.phase === 'error' ? sent.reportId : null;
    try {
      if (!reportId) {
        setSent({ phase: 'sending', step: 'Criando o reporte…' });
        const useShot = d.attachScreenshot && shot && shot.size > 0 ? shot : null;
        const input = buildReport(d, {
          app,
          device: dev,
          amp,
          log: d.attachLog ? logRing.text(LIMITS.reportLog) : undefined,
          screenshot: useShot ? { contentType: 'image/jpeg', size: useShot.size } : null,
        });
        const r = await cloud.createReport(input);
        reportId = r.report.id;
        if (useShot && r.screenshotUpload) {
          setSent({ phase: 'sending', step: 'Enviando o print…' });
          const up = r.screenshotUpload;
          const res = await new File(useShot.uri).upload(up.url, {
            httpMethod: 'PUT',
            uploadType: UploadType.BINARY_CONTENT,
            headers: up.headers ?? { 'Content-Type': 'image/jpeg' },
            mimeType: 'image/jpeg',
          });
          if (res.status < 200 || res.status >= 300) console.log(`[reporte] print: S3 respondeu ${res.status} (segue sem o print)`);
        }
      }
      setSent({ phase: 'sending', step: 'Criando a issue no GitHub…' });
      const rep = await cloud.submitReport(reportId);
      setSent({ phase: 'done', report: rep });
    } catch (e) {
      const msg = e instanceof CloudError && e.code === 'conflict' ? 'outro envio deste reporte está em andamento; espere 1 minuto' : describeError(e);
      setSent({ phase: 'error', message: msg, reportId });
    }
  };

  const reset = () => {
    setSent({ phase: 'idle' });
    setD({ kind: d.kind, title: '', description: '', ...defaultsFor(d.kind) });
  };

  if (sent.phase === 'done') {
    const r = sent.report;
    return (
      <View style={{ gap: 14 }}>
        <Text style={cs.title}>{r.kind === 'bug' ? 'Bug reportado' : 'Ideia enviada'}</Text>
        <Block title={r.issueNumber ? `Issue #${r.issueNumber}` : 'Reporte registrado'} text={`ID do reporte: ${r.id} (log e print ficam privados).`}>
          <View style={cs.row}>
            {!!r.issueUrl && <Btn label="Abrir no GitHub" primary onPress={() => Linking.openURL(r.issueUrl!)} />}
            <Btn label="Novo reporte" onPress={reset} />
          </View>
        </Block>
      </View>
    );
  }

  const rows: [string, string][] = [
    ['App', `${app.version}${app.build ? ` (build ${app.build})` : ''}`],
    ['Android', dev.android ?? '—'],
    ['Celular', dev.model],
    ['Amp', amp ? `${amp.model} · ${amp.firmware}` : 'não conectado'],
  ];

  return (
    <View style={{ gap: 14 }}>
      <View style={{ gap: 3 }}>
        <Text style={cs.title}>Reportar bug / Sugerir ideia</Text>
        <Text style={cs.hint}>
          Vira uma issue <Text style={{ fontWeight: '700' }}>pública</Text> no GitHub do projeto: título, descrição e as versões abaixo. O log e o print
          ficam privados (a issue só mostra o ID do reporte). Atalho: segurar a engrenagem do topo.
        </Text>
      </View>

      {!signedIn && (
        <Block title="Precisa entrar na nuvem" text={st.phase === 'unavailable' ? 'Este APK não tem os módulos da nuvem: recompile o app.' : 'O reporte vai pela sua conta da nuvem (uma vez por aparelho).'}>
          {st.phase !== 'unavailable' && <Btn label="Ir para Nuvem → Entrar" primary onPress={onGoCloud} />}
        </Block>
      )}

      <Block index={1} title="O que aconteceu">
        <Seg2 options={[['bug', 'BUG'], ['idea', 'IDEIA']]} value={d.kind} onPick={setKind} />
        <Field label={`TÍTULO (${d.title.trim().length}/${LIMITS.reportTitle})`} value={d.title} onChangeText={(t) => setD({ ...d, title: t })} maxLength={LIMITS.reportTitle} placeholder={d.kind === 'bug' ? 'ex. Salvar trava no canal B: CH2' : 'ex. Atalho para trocar de canal no Studio'} autoCapitalize="sentences" autoCorrect />
        <Field label="DESCRIÇÃO" value={d.description} onChangeText={(t) => setD({ ...d, description: t })} maxLength={LIMITS.reportDescription} multiline placeholder={d.kind === 'bug' ? 'O que fez, o que esperava e o que aconteceu.' : 'Como funcionaria.'} autoCapitalize="sentences" autoCorrect />
      </Block>

      <Block index={2} title="Anexos" text={d.kind === 'bug' ? 'Ajudam a achar o problema. Privados.' : 'Numa ideia não vão por padrão; marque se ajudar.'}>
        <Check label={`Últimas linhas do log do app (${logRing.lines().length} linhas, privado)`} on={d.attachLog} onPress={() => setD({ ...d, attachLog: !d.attachLog })} />
        <View style={[cs.row, { flexWrap: 'nowrap', alignItems: 'flex-start' }]}>
          <View style={{ flex: 1 }}>
            <Check label={shot ? 'Print da tela que estava aberta (privado)' : 'Print da tela: não tirado'} on={d.attachScreenshot && !!shot} disabled={!shot} onPress={() => setD({ ...d, attachScreenshot: !d.attachScreenshot })} />
            {shot && (
              <Btn
                label="Tirar o print"
                small
                onPress={() => {
                  dropScreenshot();
                  setShot(null);
                  setD({ ...d, attachScreenshot: false });
                }}
              />
            )}
          </View>
          {/* espaço fixo: a miniatura some sem mexer no resto */}
          <View style={{ width: 176, height: 82, borderRadius: 8, overflow: 'hidden', backgroundColor: '#0E0F11' }}>
            {shot && <Image source={{ uri: shot.uri }} style={{ width: 176, height: 82, opacity: d.attachScreenshot ? 1 : 0.35 }} resizeMode="contain" accessibilityLabel="Miniatura do print" />}
          </View>
        </View>
        <View style={cs.table}>
          {rows.map(([a, b], i) => (
            <View key={a} style={[cs.tRow, i > 0 && cs.tLine]}>
              <Text style={cs.tKey}>{a}</Text>
              <Text style={cs.tVal} selectable>{b}</Text>
            </View>
          ))}
        </View>
        <Text style={cs.small}>Versões, Android, celular e amp vão na issue (públicos).</Text>
      </Block>

      <View style={cs.row}>
        <Btn label={sent.phase === 'error' && sent.reportId ? 'Tentar de novo' : d.kind === 'bug' ? 'Enviar bug' : 'Enviar ideia'} primary onPress={send} busy={busy} disabled={!signedIn || !!problem} />
        <Text style={busy ? cs.hint : sent.phase === 'error' ? cs.err : cs.small} numberOfLines={2}>
          {busy ? sent.step : sent.phase === 'error' ? `Erro: ${sent.message}` : problem ?? ''}
        </Text>
      </View>
    </View>
  );
}
