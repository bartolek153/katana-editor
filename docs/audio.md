# Áudio: captura, tocar junto, mix, vídeo, afinador e BPM

Código: `app/modules/katana-usb/android/src/main/cpp/` (captura), `app/modules/katana-player/` (player,
mix, vídeo, BPM), `app/native/tuner/` (afinador), `app/src/{audio,player,video,tuner}/` (lógica JS).
Plano e resultados dos testes de validação: [`docs/planos/PLANO_GRAVACAO.md`](planos/PLANO_GRAVACAO.md).

## 1. O que o amp manda pelo USB

| Item | Valor |
|---|---|
| Interface / endpoint | 2, alt 1, isócrono IN `0x8E`, 1 pacote por microframe (8000/s), 96–112 bytes (6–7 quadros) |
| Formato | **48 kHz, float32, 4 canais intercalados** |
| Canais 1/2 | som processado (com efeitos), estéreo |
| Canais 3/4 | guitarra seca (DI), mono duplicado, ~9–18 dB abaixo |

O Android não oferece o amp como placa de som (classe `FF`) e a API USB Java não faz isócrono, então a
captura é feita com **libusb** (NDK) sobre o fd do `UsbManager`. Medido no aparelho: 10 min a 48 000,5 Hz
sem perdas com o editor em uso.

## 2. Pipeline da captura

```mermaid
flowchart LR
  subgraph USB["thread USB - katana_audio.c"]
    X["8 transferências isócronas<br/>× 32 pacotes em voo"] --> CB["callback libusb<br/>só copia quadros"]
    CB --> MT["ac_engine_mark_time<br/>CLOCK_MONOTONIC"]
  end
  CB --> Ring[("anel SPSC lock-free<br/>4 MiB ≈ 5,4 s")]
  subgraph W["thread de escrita"]
    Rd["lê do anel"] --> Meter["medidor<br/>pico, RMS, clips"]
    Rd --> Tap["derivação tap"]
    Rd --> Wav["WAV float 32<br/>se gravando, com rampa de 3 ms"]
  end
  Ring --> Rd
  Tap --> Tuner["afinador C<br/>canal 3"]
  Wav --> Files[("take_....wav<br/>take_..._seco.wav")]
  Meter --> Ev1["onAudioLevel a cada 50 ms<br/>+ CPU e bateria a cada 1 s"]
  Tuner --> Ev2["onTuner ~20/s"]
  Wav --> Ev3["onAudioStatus<br/>início e fim da gravação"]
```

- **Captura contínua** enquanto a aba Studio está aberta; "Gravar" só liga/desliga a escrita (começa no
  próximo bloco, sem cortes).
- Layouts: `stereo` (canais 1/2), **`stereo+dry`** (padrão: estéreo + `_seco.wav` mono do canal 3) e
  `quad` (4 canais crus, diagnóstico).
- **Recuperável**: o cabeçalho WAV é reescrito a cada 1 s gravado com escrita direta no fd; se o app morrer,
  `listRecordings` repara o cabeçalho. Fim da gravação tem motivo: `user`, `device` (amp desconectado),
  `io`, `limit` (4 GB do WAV, ~3 h estéreo), `capture`.
- Anel cheio não bloqueia a thread USB: conta `lostFrames`.

### 2.1 Relógio da captura

Cada quadro capturado ganha um instante em `CLOCK_MONOTONIC`: depois de cada transferência a thread USB
registra (instante agora − índice do quadro / taxa); em janelas de 1 s fica o **menor** valor (o que chegou
com menos atraso). A gravação devolve `startNs` (1º quadro) e `endNs` (fim do último). O `katana-player`
usa `System.nanoTime()`, que no Android é o mesmo relógio. Isso é a base de todo alinhamento abaixo.

## 3. Player de backing track

```mermaid
flowchart LR
  Src["arquivo importado<br/>MP3, M4A, OGG, FLAC, WAV, MP4..."] --> Dec["Decoder<br/>MediaExtractor + MediaCodec"]
  Dec --> Res["Resampler polifásico<br/>sinc Kaiser, ~90 dB"]
  Res --> Cache[("cache WAV 16 bits<br/>48 kHz estéreo")]
  Cache --> AB["loop A-B"]
  AB --> Son{"velocidade ≠ 100 %<br/>ou tom ≠ 0?"}
  Son -- "sim" --> Sonic["Sonic WSOLA<br/>blocos de 480 quadros"]
  Son -- "não" --> Vol["volume com rampa"]
  Sonic --> Vol
  Vol --> Click["clique<br/>BPM e batida 1 da música"]
  Click --> AT["AudioTrack float<br/>blocos de 10 ms"]
  AT --> Out(["fone BT / alto-falante"])
  AT -. "getTimestamp ~30/s" .-> Log[("ClockLog<br/>ns, quadro, velocidade, flags")]
```

- **Âncora de relógio**: "no instante `ns` o quadro `frame` da música estava saindo no fone", com a
  velocidade naquele trecho; flag `PRECISE` (veio de `AudioTrack.getTimestamp`) e `JUMP` (seek, loop).
- `Timeline.kt` faz a contabilidade entre posição da fonte, entrada do Sonic e saída do `AudioTrack`,
  descontando o atraso interno do Sonic (`bufferedInputFrames`).
- `getOutputInfo` informa tipo de saída (Bluetooth, alto-falante...) e atrasos reportado/medido.
- `clockFit.ts` ajusta cada trecho contínuo por uma **reta** (mínimos quadrados, sem pontos fora da curva):
  medido no celular, resíduo ~2,7 ms e deriva ~10 ppm num fone BT.

## 4. Tocar junto e gravar

O guitarrista ouve a música no fone e toca; a captura grava o que sai do amp. A amostra capturada no
instante `t` foi tocada ouvindo o quadro da música que saía em `t − atraso`, onde **atraso** é a soma do que
o relógio não vê (Bluetooth que não informa direito, latência da captura, costume de quem toca). Ele é
**calibrado por saída de áudio** e guardado em `prefs.json` (`syncDelays`).

```mermaid
sequenceDiagram
  autonumber
  actor G as Guitarrista
  participant S as StudioScreen / usePlayAlong
  participant U as katana-usb
  participant P as katana-player
  participant A as Katana

  G->>S: Gravar, com a música ligada
  S->>U: startRecording()
  U-->>S: caminho do WAV
  par em paralelo
    S->>A: RQ1 do patch inteiro - timbre da tomada
  and
    S->>P: play() - a música sai no fone
  end
  G->>A: toca junto
  A->>U: áudio isócrono, carimbado em CLOCK_MONOTONIC
  G->>S: Parar
  S->>U: stopRecording()
  U-->>S: startNs, endNs, frames
  S->>P: pause() + getClockLog(desde o início)
  S->>S: takeMap(log, startNs, endNs, frames, atraso)
  S->>U: writeSyncFile - take.sync.json v2
  S->>P: mixTake(tomada, música, map, speeds, semis)
  P-->>S: take_mix.wav
```

### 4.1 `takeMap`

Amostra o alinhamento a cada 5 ms (240 quadros) e guarda só os pontos onde a música deixa de andar junto
(salto, pausa, troca de velocidade): `[quadroTomada, quadroMúsica, ...]` (−1 = música parada) + a velocidade
de cada ponto. Também calcula fração tocando, saltos e velocidades vistas. O mix é bloqueado só se a música
não tocou ou se o **tom** mudou no meio da tomada (o tom não fica no relógio; `pitchEnd`).

### 4.2 Calibração

| Modo | Como | Mede |
|---|---|---|
| `captador` | fone encostado no captador da guitarra; 40 cliques a 120 BPM | só os aparelhos (fone + captura), sem reação humana |
| `tocar` | nota abafada junto com o clique; 4 de contagem + 8 a 90 BPM | inclui o costume de quem toca |
| `ouvido` | ajuste fino de uma tomada (`nudgeMs`) levado para a saída com "Usar no fone" | o que soa certo |

`detectOnsets` acha ataques na envoltória do canal seco (blocos de 1 ms); `estimateDelay` pareia cliques e
notas e tira a mediana. No modo "tocar" o atraso variou 56–157 ms entre rodadas (reação humana), por isso
existe o modo captador.

### 4.3 Mix com velocidade e tom

`Mix.kt` lê a tomada (float 32) e a música seguindo o mapa: entre dois pontos do mesmo trecho interpola
(absorve a deriva entre relógios); depois de um salto segue a velocidade do ponto. Com velocidade ≠ 1 ou
tom ≠ 0, `MusicRender.kt` passa a música pelo **mesmo Sonic do player** (blocos de 480, 100 ms de
pré-rolagem, recomeça em saltos) e desconta o atraso do Sonic com a mesma estimativa do player, então a
música entra no mix onde o relógio diz que ela tocou. Erro residual = o do próprio WSOLA (testes:
média < 0,6 ms, máximo ~3 ms em cliques secos). Saída: WAV 16 bits estéreo com dither, música a −6 dB.

### 4.4 Exportação

```mermaid
flowchart LR
  T["tomada"] --> C{"conteúdo"}
  C -- "mix, nível 0-100 %" --> M["mixTake"]
  C -- "só a guitarra" --> G["take.wav"]
  C -- "seco" --> D["take_seco.wav"]
  M --> F{"formato"}
  G --> F
  D --> F
  F -- "WAV 16 bits" --> W["cache/export"]
  F -- "M4A AAC-LC 192 kbps" --> E["MediaCodec"] --> W
  F -- "Vídeo MP4" --> V["muxVideo"] --> W
  W --> Sh["Compartilhar<br/>FileProvider"]
  W --> Sv["Salvar<br/>MediaStore: Music ou Movies / Katana Editor"]
```

MP3 não é oferecido (o Android não tem codificador MP3). A pasta `cache/export` é limpa a cada exportação
(arquivos com mais de 24 h).

## 5. Vídeo da câmera

Com "Vídeo" ligado, o `expo-camera` (CameraX) grava `<tomada>_cam.mp4` **com o microfone**; o microfone só
serve para alinhar e não entra no vídeo final.

```mermaid
sequenceDiagram
  autonumber
  participant J as useTakeVideo
  participant Cam as expo-camera
  participant U as katana-usb
  participant P as katana-player

  J->>Cam: recordAsync() - guarda callNs
  Cam-->>J: eventos de progresso - marca chegada em nowNs
  J->>U: startRecording() no 1º evento, até 2 s
  Note over J: parar a tomada para a câmera
  J->>U: adoptCameraFile - take_cam.mp4
  J->>J: searchWindow: palpite pelo relógio + janela -0,3 / +0,8 s
  J->>P: alignVideo(cam, take.wav e take_seco.wav, janela)
  P-->>J: offsetMs, confiança
  J->>J: chooseVideoOffset: som se confiança ≥ 0,12, senão relógio
  J->>U: writeSyncFile - take.video.json
  J->>P: muxVideo(cam, take_mix.wav, take_video.mp4, D)
```

- **Relógio** (grosso): cada evento de progresso diz "já gravei d s" e chega ao JS depois do instante a que
  se refere; `min(chegada − d)` é o melhor palpite do 1º quadro (somam-se ~50 ms de latência típica). Erro
  esperado: dezenas a centenas de ms.
- **Som** (fino): `VideoSync.kt` correlaciona a função de ataques (subida de energia em dB, blocos de 1 ms) do
  microfone com a da tomada e do seco. Na JVM com sala simulada: erro < 0,3 ms, confiança ~0,4 (outra
  tomada ~0,01). Precisão real limitada pelo sincronismo áudio×vídeo do MP4 da câmera (±1 quadro).
- `muxVideo`: vídeo copiado sem recodificar a partir de um quadro-chave + áudio em AAC deslocado por D.
- **Nada disso foi testado no celular ainda.**

## 6. Afinador

```mermaid
flowchart LR
  In["canal 3 - seco<br/>48 kHz"] --> F1["DC + passa-baixa 2 kHz"]
  F1 --> Dn["decimação para 12 kHz"]
  Dn --> Y["YIN<br/>quadro 60 ms, 50-1400 Hz"]
  Y --> Ref["refinamento em 48 kHz<br/>passa-baixa em 1,25 × f0"]
  Ref --> Gate{"nível acima de -65 dBFS<br/>com histerese?"}
  Gate -- "não" --> Off["inativo"]
  Gate -- "sim" --> Conf["confirmação em 2 análises<br/>suavização em cents"]
  Conf --> Note["nota com histerese<br/>corda mais próxima"]
  Note --> Ev["onTuner ~20/s"]
```

- Roda em C na thread de escrita da captura (`tuner_t` ≈ 74 KB, sem alocação); só o resultado vai ao JS.
- Configurável: A4 430–450 Hz, afinação (cordas em MIDI; vazio = cromático), `fmin` (4 semitons abaixo da
  corda mais grave da afinação escolhida).
- Testes sintéticos (`npm run test:tuner`): 90 notas, erro máximo 0,77 cent, nenhum erro de oitava, ±3 cents
  em ~113 ms. **Testado no amp com a guitarra: OK.** Limite conhecido: power chord lê a periodicidade comum,
  uma oitava abaixo da tônica (afinador monofônico).

## 7. BPM e treino de velocidade

`Tempo.kt` (`KatanaPlayer.analyzeTempo`), sobre a música decodificada:

1. Força dos ataques a cada 10 ms: energia em graves (< ~150 Hz) e agudos (> ~2 kHz), em log, só as subidas.
2. Período: autocorrelação entre 60 e 200 BPM com peso em torno de 120 BPM e reforço do dobro do período
   (evita meio tempo / tempo dobrado), pico interpolado.
3. Fase: a grade que soma mais ataques; `beatFrame` = quadro de uma batida.
4. Em janelas de 20 s: mediana das confiáveis e refino só no trecho que bate (±3 %); `tempoRange` guarda a
   faixa quando a música muda de andamento.

Música sem BPM é analisada sozinha ao carregar; o Estudo tem "Detectar BPM" e "Batida 1 aqui".

### 7.1 Cortar a backing track

Na janela Estudo dá para cortar um trecho da música (`useMusicLibrary().trim` → `KatanaPlayer.trimSong(file, a, b)`,
quadros de 48 kHz, mínimo 1 s). O nativo lê o cache decodificado, aplica rampas de 10 ms nas pontas cortadas e grava
`files/music/corte_<ms>.wav` (WAV 16 bits 48 kHz estéreo, via `.part` + renomear), copiando também para o cache
(não precisa decodificar de novo). O corte entra na biblioteca como **música nova** (`trimmedSong`): título com o
trecho ("Título (1:30–2:45)"), mesmo BPM, batida 1 e loop A–B deslocados para o novo início (o loop só fica se
couber), mesmo timbre. A original não muda.

### 7.2 Treino de velocidade e timbre da música

O **treino de velocidade** (`player/trainer.ts` + `useSpeedTrainer`) toca o loop A–B começando em X %, sobe
Y % a cada N voltas até a meta (volta detectada pela posição voltando ao começo do loop).

O **timbre da música** (patch inteiro guardado em `Song.timbre`) é carregado no amp (`loadDump`, sem gravar
em canal) uma vez quando a música é carregada.
