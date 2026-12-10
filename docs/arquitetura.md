# Arquitetura

Visão de engenharia do **Katana Editor**: um app Android (Expo / React Native, TypeScript) que conversa com o
amplificador BOSS Katana-50 Gen 3 por USB, edita o patch como o BOSS Tone Studio (BTS) faz, grava o áudio
que o amp manda pelo mesmo cabo e oferece ferramentas de estudo (backing track, looper, afinador, rotina).

> Detalhes do protocolo em [protocolo.md](protocolo.md); áudio em [audio.md](audio.md); looper em
> [looper.md](looper.md); formatos de arquivo em [dados.md](dados.md).

## 1. Restrições que moldaram o desenho

| Restrição | Consequência |
|---|---|
| O amp é **classe USB `FF`** (vendor-specific), não é USB-MIDI nem USB Audio class compliant | O Android não o oferece como MIDI nem como placa de som. O app abre o dispositivo direto pelo `UsbManager` (módulo nativo próprio). |
| A API USB do Android (Java/Kotlin) **não faz transferências isócronas** | A captura de áudio usa **libusb em C (NDK)** sobre o mesmo descritor de arquivo (fd) que o Kotlin abriu (`libusb_wrap_sys_device`). |
| MIDI e áudio dividem **a mesma conexão USB** | Um único módulo nativo (`katana-usb`) cuida das duas coisas; a interface MIDI (3) fica com o Kotlin (bulk síncrono), as de áudio (1/2) com a libusb. |
| O celular tem **uma porta USB-C** (ocupada pelo amp) | A música de fundo sai no **fone Bluetooth** (ou no alto-falante do celular); a guitarra sai no alto-falante do amp. O atraso do fone precisa ser compensado na gravação. |
| Expo Go não carrega módulos nativos | O app roda como *development build* / APK próprio; sem o módulo (Expo Go) ele cai no **amp simulado** (`MockTransport`). |
| Uso pessoal, em casa, tela em paisagem | Sem loja, sem conta, sem servidor: tudo fica em arquivos no celular. Paisagem nos dois sentidos (`sensorLandscape`, plugin `withSensorLandscape.js`), porque o `"orientation": "landscape"` do Expo fixa um lado só. |

## 2. Camadas

```mermaid
flowchart TB
  subgraph UI["Telas (src/screens, src/ui)"]
    Pedals["PedalsScreen<br/>topo + abas"]
    Eq["EqTab"]
    Presets["PresetsTab"]
    Studio["StudioScreen<br/>Tomadas | Looper"]
    Rotina["RoutineScreen"]
    Settings["SettingsScreen<br/>modal"]
  end

  subgraph Hooks["Hooks de estado (React)"]
    useKatana["useKatana<br/>amp/state.ts"]
    useSystem["useSystem<br/>amp/system.ts"]
    usePresets["usePresets<br/>amp/presetStore.ts"]
    useRecorder["useRecorder<br/>audio/"]
    usePlayer["usePlayer / useMusicLibrary<br/>player/"]
    usePlayAlong["usePlayAlong<br/>player/"]
    useLooper["useLooper<br/>looper/"]
    useTakeVideo["useTakeVideo<br/>video/"]
  end

  subgraph Pure["Lógica pura, testada com node:test"]
    protocol["protocol/<br/>sysex, usbMidi, params, katana"]
    ampLogic["amp/<br/>client, patch, save, backup, systemModel, eqModel"]
    sync["player/<br/>clock, clockFit, takeSync, calibration, trainer"]
    loopLogic["looper/<br/>model, machine, align"]
    misc["video/videoSync, routine/model, tuner/notes, prefs/model"]
  end

  subgraph Transport["Transporte (src/transport)"]
    UsbT["UsbTransport"]
    MockT["MockTransport<br/>amp simulado"]
  end

  subgraph Native["Módulos nativos (app/modules)"]
    KUsb["katana-usb<br/>Kotlin + C/JNI + libusb"]
    KPlayer["katana-player<br/>Kotlin"]
    Tuner["native/tuner<br/>C99"]
  end

  subgraph Android["Android"]
    UsbManager["UsbManager / usbfs"]
    AudioTrack["AudioTrack"]
    MediaCodec["MediaExtractor / MediaCodec / MediaMuxer"]
    Camera["CameraX via expo-camera"]
    Store["MediaStore / FileProvider"]
  end

  UI --> Hooks
  Hooks --> Pure
  useKatana --> Transport
  UsbT --> KUsb
  useRecorder --> KUsb
  usePlayer --> KPlayer
  usePlayAlong --> KUsb
  usePlayAlong --> KPlayer
  useLooper --> KUsb
  useLooper --> KPlayer
  useTakeVideo --> Camera
  useTakeVideo --> KPlayer
  KUsb --> Tuner
  KUsb --> UsbManager
  KPlayer --> AudioTrack
  KPlayer --> MediaCodec
  KPlayer --> Store
```

Regras que valem em todo o código:

- **Lógica pura separada do React/Android.** Tudo que é conta (SysEx, mapa de endereços, alinhamento de
  relógios, agenda do looper, validação de arquivos) fica em funções puras com testes (`*.test.ts`). Os hooks
  só ligam essas funções ao estado da tela e aos módulos nativos. No nativo, o mesmo vale: `audio_core.c`
  (sem libusb/JNI), `Timeline.kt`, `Mix.kt`, `MusicRender.kt`, `LayerMixer.kt`, `LoopFiles.kt`, `Tempo.kt`,
  `VideoSync.kt` são testados no PC.
- **O amp é a fonte da verdade do som.** O app não mantém uma cópia própria do patch: lê do amp ao conectar
  e quando o amp notifica mudanças, e escreve na hora (DT1) cada ajuste.
- **Escritas perigosas atrás de interruptor.** `PATCH_WRITE_ENABLED` (`protocol/katana.ts`) desliga o
  "Salvar no canal"; o app só grava nos 4 canais visíveis (`WRITABLE_PATCHES`).

## 3. Componentes

```mermaid
flowchart LR
  subgraph JS["JavaScript"]
    App["App.tsx<br/>escolhe USB ou simulado"]
    AmpClient["AmpClient<br/>fila RQ1/DT1, notificações,<br/>espaçamento como o BTS"]
    Parser["UsbMidiParser / packSysEx"]
    Rec["useRecorder"]
    PA["usePlayAlong<br/>takeMap, sync.json, mix"]
    LP["useLooper<br/>agenda + recorte"]
  end

  subgraph KUSB["katana-usb"]
    KUsbModule["KatanaUsbModule.kt<br/>permissão, interface 3,<br/>thread de leitura bulk 0x84"]
    AudioCapture["AudioCapture.kt<br/>interface 2, arquivos, eventos"]
    JNI["katana_audio.c<br/>libusb, thread USB,<br/>thread de escrita"]
    Core["audio_core.c<br/>anel SPSC, WAV, medidor, relógio"]
    TunerC["tuner.c<br/>YIN"]
  end

  subgraph KPL["katana-player"]
    PlayerModule["KatanaPlayerModule.kt"]
    Engine["PlayerEngine<br/>thread de áudio"]
    Decoder["Decoder + Resampler"]
    Sonic["Sonic<br/>velocidade e tom"]
    MixK["Mix + MusicRender"]
    LayerMixer["LayerMixer + LoopFiles"]
    TempoK["Tempo"]
    VideoK["TakeVideo + VideoSync"]
    ExportK["Export<br/>AAC, MediaStore"]
  end

  App --> AmpClient --> Parser --> KUsbModule
  KUsbModule -- "onData" --> Parser
  Rec --> AudioCapture --> JNI --> Core
  JNI --> TunerC
  AudioCapture -- "onAudioLevel, onAudioStatus, onTuner" --> Rec
  PA --> PlayerModule
  LP --> PlayerModule
  PlayerModule --> Engine
  Engine --> Sonic
  Engine --> LayerMixer
  PlayerModule --> Decoder
  PlayerModule --> MixK
  MixK --> Sonic
  PlayerModule --> TempoK
  PlayerModule --> VideoK
  PlayerModule --> ExportK
```

### 3.1 `katana-usb` (Kotlin + C)

- `KatanaUsbModule.kt`: acha o dispositivo `0582:02F0`, pede permissão, toma a **interface 3 alt 0**
  (bulk OUT `0x03` / IN `0x84`), roda uma thread de leitura que entrega cada transferência ao JS
  (`onData`), avisa ligar/desligar do amp (`onStatus`). O empacotamento USB-MIDI é feito no JS
  (`src/protocol/usbMidi.ts`). Se uma escrita falhar, tenta destravar: `CLEAR_FEATURE(ENDPOINT_HALT)` nos dois
  endpoints e troca alt 1 → alt 0, e repete uma vez, com diagnóstico na mensagem de erro.
- `AudioCapture.kt` + `KatanaAudio.kt`: toma a interface 2 à força (solta o `snd-usb-audio` do kernel),
  chama o C, gerencia a pasta `gravacoes/`, repara WAV com cabeçalho velho, lê/escreve os arquivos
  laterais (`.sync.json`, `.video.json`), emite `onAudioLevel` (50 ms), `onAudioStatus` e `onTuner`.
- `katana_audio.c`: libusb com o fd do Kotlin; **thread USB** (8 transferências × 32 pacotes isócronos em
  voo) só copia quadros para o anel; **thread de escrita** mede nível, escreve WAV e alimenta o afinador.
- `audio_core.c`: núcleo testável no PC (anel SPSC lock-free de 4 MiB ≈ 5,4 s, WAV float 32, medidor,
  reparo, relógio por quadro em `CLOCK_MONOTONIC`).
- `native/tuner/` (C99, ligado pelo `CMakeLists.txt` do `katana-usb` com `add_subdirectory`): afinador sobre o
  canal 3 (guitarra seca).

### 3.2 `katana-player` (Kotlin)

- Importa áudio (seletor de arquivos ou "Compartilhar" de outro app), decodifica qualquer formato que o
  Android abre (`MediaExtractor` + `MediaCodec`), converte para **48 kHz estéreo** (resampler polifásico sinc
  com janela Kaiser) e guarda um cache WAV 16 bits.
- `PlayerEngine`: thread de áudio própria escrevendo em `AudioTrack` (blocos de 10 ms): loop A–B, Sonic
  (velocidade 50–150 % e tom ±6 semitons, só quando diferente de 100 % / 0), volume, clique. Registra
  **âncoras de relógio** (`System.nanoTime`, quadro da música, velocidade) ~30 vezes por segundo.
- Modo looper: no lugar da música, `LayerMixer` soma N camadas em loop.
- Mix da tomada com a música (`Mix.kt` + `MusicRender.kt`), BPM (`Tempo.kt`), vídeo (`TakeVideo.kt` +
  `VideoSync.kt`), exportação (AAC via `MediaCodec`, Compartilhar via `FileProvider`, Salvar via `MediaStore`).
- `sonic/Sonic.java`: biblioteca Sonic (WSOLA) embutida no módulo.

## 4. Implantação

```mermaid
flowchart LR
  Guitarra(["Guitarra"]) -- "cabo P10" --> Amp

  subgraph Amp["BOSS Katana-50 Gen 3<br/>USB 0582:02F0"]
    I1["Interface 1<br/>áudio playback, iso OUT 0x0D"]
    I2["Interface 2<br/>áudio captura, iso IN 0x8E<br/>4 canais float 48 kHz"]
    I3["Interface 3<br/>MIDI, bulk 0x03 / 0x84"]
    Falante["Alto-falante do amp"]
  end

  subgraph Phone["Celular Android"]
    AppNode["Katana Editor<br/>com.katanaeditor.app"]
    FS[("Arquivos do app<br/>filesDir, cache, gravacoes")]
  end

  Fone(["Fone Bluetooth<br/>ou alto-falante do celular"])

  I3 <-- "SysEx em USB-MIDI" --> AppNode
  I2 -- "isócrono, libusb" --> AppNode
  AppNode --> FS
  AppNode -- "A2DP: backing track, loop, clique" --> Fone

  subgraph PC["PC Linux (desenvolvimento)"]
    Py["tools/katana.py / tools/katana_gui.py<br/>raw MIDI do ALSA"]
    Usbmon["usbmon + tools/usbmon_sysex.py"]
  end
  PC -. "USB, quando o amp não está no celular" .-> Amp
```

- A interface 1 (playback para o amp) não é usada pelo app.
- O celular não carrega enquanto o amp ocupa a porta USB-C; durante testes o `adb` é usado pelo Wi-Fi.

## 5. Concorrência e tempo real

| Onde | Threads | Cuidados |
|---|---|---|
| MIDI (JS) | 1 fila de promessas no `AmpClient` | Leituras e escritas na mesma fila (uma resposta não cruza com outra pergunta). Cada envio é espaçado por `bytes/3125 s + 20 ms`, como o BTS. Knobs: no máximo 1 escrita a cada 40 ms por endereço. |
| MIDI (Kotlin) | thread de leitura bulk; escrita síncrona com `writeLock` | `open`/`close` serializados (`openLock` no Kotlin e fila `inOrder` no `UsbTransport`), para a reconexão não derrubar a conexão nova. |
| Captura (C) | thread USB (prioridade de áudio se o sistema deixar) → anel SPSC → thread de escrita | Callback da libusb não aloca nem faz IO. Anel cheio conta `lostFrames` em vez de bloquear. |
| Player (Kotlin) | thread de áudio do `PlayerEngine`; executor para mix/exportação | Comandos atendidos em ≤ 10 ms (escrita não bloqueante). `LayerMixer` troca a lista inteira de camadas (cópia ao escrever) e aplica rampas de 10 ms. |
| Relógio comum | `CLOCK_MONOTONIC` em todos | A captura carimba quadros com `clock_gettime(CLOCK_MONOTONIC)`; o player usa `System.nanoTime()` (o mesmo relógio no Android); a câmera é alinhada pelos eventos de progresso medidos com `KatanaPlayer.nowNs()`. |

## 6. Decisões registradas

1. **React Native com Expo** (SDK 58, RN 0.88), sem Expo Router (uma tela com abas próprias). Interface em
   paisagem, tema escuro, destaque azul.
2. **Empacotamento USB-MIDI no JS**: o nativo só move bytes; o parser de SysEx e os testes ficam no
   TypeScript, conferidos byte a byte com a captura do BTS.
3. **Mapa de parâmetros vindo do próprio BTS**: o `.exe` do BTS tem a interface HTML/JS num ZIP; scripts
   Python extraem o mapa de endereços e o modelo de edição para `app/src/data/` (ver README, ferramentas).
4. **libusb dentro do app** com o fd do `UsbManager` (sem root, sem descoberta de dispositivos). Não usar o
   *auto-detach* da libusb (causa `EBUSY` quando o Kotlin já tomou a interface).
5. **Captura contínua com a aba Studio aberta**; gravar só liga/desliga a escrita (sem cortes, com rampa
   de 3 ms).
6. **WAV float 32** nas gravações (as amostras exatas do amp); 16 bits / AAC só na exportação.
7. **Relógio comum + calibração** em vez de tentar medir o atraso do Bluetooth em tempo real.
8. **Arquivos JSON no celular** (presets, músicas, preferências, rotina, backups) com leitura tolerante
   (campo inválido volta ao padrão; item estragado é descartado sem derrubar o resto) e troca atômica onde
   perder dados doeria (presets, backups, WAV/MP4 gerados).
9. **Amp simulado** (`MockTransport`): memória por endereço, troca/gravação de patch e região SYSTEM, para
   desenvolver telas sem o amp e nos testes.
