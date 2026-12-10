# Arquivos no Android

Onde o app guarda cada coisa no celular. Pacote: `com.katanaeditor.app`. Cada caminho abaixo foi conferido
no código (as referências estão na tabela do fim).

São quatro áreas:

| Área | Caminho típico | API | Quem enxerga |
|---|---|---|---|
| Arquivos internos (`filesDir`) | `/data/data/com.katanaeditor.app/files` (= `/data/user/0/...`) | `Paths.document` no JS, `context.filesDir` no Kotlin | só o app; some ao desinstalar |
| Cache interno (`cacheDir`) | `/data/data/com.katanaeditor.app/cache` | `Paths.cache`, `context.cacheDir` | só o app; o Android pode limpar |
| Externo do app | `/sdcard/Android/data/com.katanaeditor.app/files` | `getExternalFilesDir(null)` | app e `adb pull`; some ao desinstalar |
| Pastas públicas | `/sdcard/Music/Katana Editor`, `/sdcard/Movies/Katana Editor` | `MediaStore` (Android 10+) | qualquer app (galeria, player); fica depois de desinstalar |

## Árvore

```text
/data/data/com.katanaeditor.app/
├── files/                                   filesDir = Paths.document
│   ├── prefs.json                           preferências (src/prefs/store.ts)
│   ├── presets.json                         biblioteca de presets (src/amp/presetStore.ts)
│   ├── presets.json.tmp                     troca atômica (some ao terminar)
│   ├── presets-estragado-<ms>.json          cópia de um presets.json ilegível ou com itens inválidos
│   ├── routine.json                         progresso da rotina (src/routine/store.ts)
│   ├── musicas.json                         biblioteca de músicas (src/player/musicStore.ts)
│   ├── music/                               áudios importados (katana-player, musicDir)
│   │   ├── <id>.<ext>                       cópia do arquivo original (mp3, m4a, ogg, flac, wav, mp4...)
│   │   ├── corte_<ms>.wav                   trecho cortado de uma música (KatanaPlayer.trimSong), 16 bits 48 kHz
│   │   └── corte_<ms>.wav.part              corte em andamento
│   └── backups/                             backups do amp (src/amp/backupStore.ts)
│       ├── katana-backup_AAAA-MM-DD_HH-MM.json
│       └── katana-backup_AAAA-MM-DD_HH-MM_2.json   mesmo minuto
└── cache/                                   cacheDir = Paths.cache
    ├── music/                               música decodificada (katana-player, cacheFor)
    │   ├── <id>.wav                         WAV 16 bits 48 kHz estéreo
    │   ├── corte_<ms>.wav                   cópia do corte (já decodificado)
    │   └── <id>.wav.part                    decodificação em andamento
    ├── export/                              arquivos para Compartilhar / Salvar; limpos após 24 h
    │   ├── katana_AAAA-MM-DD_HH-MM-SS[-com-musica|-seco].wav|.m4a|.mp4
    │   ├── katana_loop_AAAA-MM-DD_HH-MM_x<n>.wav|.m4a
    │   └── katana-backup_....json           cópia de um backup para Compartilhar
    ├── <tomada>_cam_mic.wav                 temporário do alinhamento do vídeo (apagado ao terminar)
    └── metronomo_silencio.wav               20 s de silêncio para o metrônomo da rotina

/sdcard/Android/data/com.katanaeditor.app/files/   getExternalFilesDir(null)
└── gravacoes/                               katana-usb AudioCapture.DIR (o katana-player usa a mesma)
    ├── take_AAAAMMDD_HHMMSS.wav             tomada: float 32, 48 kHz, estéreo (ou 4 canais)
    ├── take_AAAAMMDD_HHMMSS_seco.wav        guitarra seca, mono (layout stereo+dry)
    ├── take_AAAAMMDD_HHMMSS_mix.wav         tomada + música alinhada, 16 bits
    ├── take_AAAAMMDD_HHMMSS.sync.json       alinhamento, timbre, relógio
    ├── take_AAAAMMDD_HHMMSS_cam.mp4         vídeo cru da câmera, com microfone
    ├── take_AAAAMMDD_HHMMSS_video.mp4       vídeo + som da tomada/mix
    ├── take_AAAAMMDD_HHMMSS.video.json      alinhamento do vídeo
    ├── take_AAAAMMDD_HHMMSS_2.wav           mesmo segundo: sufixo _2, _3...
    └── loop_AAAAMMDD_HHMMSS/                sessão do looper (_2, _3... se repetir)
        ├── session.json
        ├── layer_<id>.wav                   camada: float 32 estéreo, L quadros
        └── rec_<n>.wav                      tomada crua da sessão

/sdcard/Music/Katana Editor/                 "Salvar em Música" (MediaStore.Audio)
/sdcard/Movies/Katana Editor/                "Salvar" de vídeo (MediaStore.Video)
```

Observações:

- Se o armazenamento externo não estiver disponível, `gravacoes/` cai para `filesDir/gravacoes`
  (`getExternalFilesDir(null) ?: filesDir`).
- Arquivos gerados pelo nativo (`_mix.wav`, `_video.mp4`, camadas, exportações, M4A) são escritos como
  `<nome>.tmp` e renomeados no fim; um `.tmp` sobrando é resto de uma operação interrompida.
- Apagar uma tomada apaga junto `_seco.wav`, `_mix.wav`, `.sync.json`, `_cam.mp4`, `_video.mp4` e `.video.json`.
- O vídeo da câmera nasce no cache do `expo-camera` e é movido para `<tomada>_cam.mp4` (`adoptCameraFile`).
- O `FileProvider` do katana-player expõe só `cache/export/` e `gravacoes/` (para "Compartilhar" e para abrir
  o vídeo da tomada no player do Android).

## Diagrama

```mermaid
flowchart LR
  subgraph Interno["filesDir - Paths.document"]
    prefs["prefs.json"]
    presets["presets.json"]
    routine["routine.json"]
    musicas["musicas.json"]
    music["music/id.ext"]
    backups["backups/*.json"]
  end
  subgraph Cache["cacheDir - Paths.cache"]
    cmusic["music/id.wav"]
    export["export/"]
    metro["metronomo_silencio.wav"]
  end
  subgraph Externo["Android/data/.../files/gravacoes"]
    take["take_*.wav + laterais"]
    loop["loop_*/"]
  end
  subgraph Publico["MediaStore"]
    mus["Music/Katana Editor"]
    mov["Movies/Katana Editor"]
  end

  Import(["seletor ou Compartilhar"]) --> music
  musicas -. "file" .-> music
  music -- "decode" --> cmusic
  cmusic -- "cortar trecho" --> music
  cmusic -- "player e mix" --> take
  Captura(["captura USB"]) --> take
  Captura --> loop
  take -- "exportar" --> export
  loop -- "exportar" --> export
  backups -- "compartilhar" --> export
  export -- "Compartilhar" --> Outros(["outros apps"])
  export -- "Salvar" --> mus
  export -- "Salvar vídeo" --> mov
```

## Como puxar para o PC

```sh
adb pull /sdcard/Android/data/com.katanaeditor.app/files/gravacoes/ local/audio_teste/android/
python3 tools/analisa_captura.py local/audio_teste/android/gravacoes/take_XXXX.wav
```

`files/` e `cache/` internos só são acessíveis com `adb shell run-as com.katanaeditor.app` (o APK é assinado
com a chave de debug, então `run-as` funciona), por exemplo:

```sh
adb shell run-as com.katanaeditor.app cat files/presets.json > presets.json
```

## Referências no código

| Caminho | Onde |
|---|---|
| `prefs.json` | `app/src/prefs/store.ts` (`new File(Paths.document, 'prefs.json')`) |
| `presets.json`, `.tmp`, `presets-estragado-*` | `app/src/amp/presetStore.ts` |
| `routine.json` | `app/src/routine/store.ts` |
| `musicas.json` | `app/src/player/musicStore.ts` |
| `backups/` e cópia em `cache/export` | `app/src/amp/backupStore.ts` |
| `metronomo_silencio.wav` | `app/src/routine/metronome.ts` |
| `files/music/`, `cache/music/` (`musicDir`, `cacheFor`), `corte_<ms>.wav` (`trimSong`), `gravacoes/`, `loop_*` | `app/modules/katana-player/.../KatanaPlayerModule.kt` |
| `cache/export` | `app/modules/katana-player/.../Export.kt` (`Export.dir`), limpeza em `usePlayAlong.ts` e `useLooper.ts` |
| `Music/` e `Movies/Katana Editor` | `Export.kt` (`RELATIVE_PATH` no `MediaStore`) |
| `gravacoes/`, sufixos `_seco`, `_mix`, `.sync.json`, `_cam`, `_video`, `.video.json` | `app/modules/katana-usb/.../AudioCapture.kt` |
| `_mic.wav` temporário | `app/modules/katana-player/.../TakeVideo.kt` |
| `rec_<n>.wav` | `app/src/looper/useLooper.ts` (`startRecording({ name: 'rec_<n>', subdir })`) |
| `FileProvider` | `app/modules/katana-player/android/src/main/res/xml/katana_player_paths.xml` |
