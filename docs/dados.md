# Dados e formatos de arquivo

Tudo fica no celular, em arquivos JSON e WAV/MP4. Não há servidor nem conta. Onde cada arquivo mora:
[arquivos-android.md](arquivos-android.md).

Princípios comuns:

- **Leitura tolerante**: cada `parse*` valida campo a campo; campo inválido volta ao padrão e item estragado
  é descartado sem derrubar o resto (`parseLibraryReport`, `parseMusicLibrary`, `parsePrefs`, `parseRoutine`,
  `parseSession`, `parseBackup`).
- **Versão no arquivo** (`v`, `version` ou `kind` + `v`) para poder evoluir o formato.
- **Troca atômica** (`.tmp` + mover) em presets, backups e nos WAV/MP4 gerados pelo nativo; o cache de
  música decodificada é escrito em `.part` e renomeado no fim.
- O **patch inteiro** (`PatchDump`) aparece em vários lugares: preset, backup, timbre da tomada, da camada do
  looper e da música. É um objeto `{ "20 00 00 00": [bytes...], ... }` com os 86 blocos do patch temporário
  (2649 bytes, cada byte 0–127); `isCompleteDump` confere todos os blocos e tamanhos.

## 1. Modelo

```mermaid
classDiagram
  direction LR

  class PatchDump {
    +blocos: 86 chaves de endereço
    +bytes: 0 a 127
  }

  class Library {
    +v: 1
    +view: grid ou list
    +presets: Preset[]
  }
  class Preset {
    +id: string
    +name: string
    +tag: Limpo, Crunch, Lead ou Canal
    +created: ms
    +from: string opcional
    +dump: PatchDump
  }

  class MusicLibrary {
    +v: 1
    +songs: Song[]
  }
  class Song {
    +id: string
    +file: string
    +title: string
    +artist, album
    +durationMs, bytes, mime, added
    +bpm, beatFrame
    +loop: a, b em quadros
    +tempoRange: min, max
    +timbre: nome + PatchDump
  }

  class Prefs {
    +reduceMotion: system, reduce ou full
    +realNames: boolean
    +syncDelays: por saída de áudio
    +videoQuality: 720p, 1080p ou 2160p
  }
  class SyncDelay {
    +delayMs: number
    +spreadMs: number
    +at: ms
    +label: string
    +mode: captador, tocar ou ouvido
  }

  class RoutineState {
    +v: 1
    +today: A, B, C, D ou L
    +plan: WeekPlan
    +bpm: por exercício
    +log: Session[]
  }

  class AmpBackup {
    +kind: katana-backup
    +v: 1
    +createdAt: ms
    +model: string ou null
    +channels: BackupChannel[]
    +system: blocos SYSTEM
  }
  class BackupChannel {
    +patch: 1, 2, 5 ou 6
    +label, name
    +dump: PatchDump
  }

  class SyncFile {
    +version: 2
    +startedAt, timbre
    +song: id, file, title
    +delayMs, nudgeMs, calibrated
    +output, outputLabel
    +pitch, pitchEnd
    +startNs, endNs, frames
    +musicStartFrame, playingFraction
    +speeds, jumps, mixProblem
    +log: ClockLog
  }
  class VideoInfo {
    +version: 1
    +cam: string
    +offsetMs, method, confidence
    +guessMs, from, facing, mute
    +callNs, videoStartEstNs, takeStartNs
  }
  class Take {
    +take_X.wav
    +take_X_seco.wav
    +take_X_mix.wav
  }

  class LoopSession {
    +version: 1
    +createdAt: ms
    +settings: LoopSettings
    +length: quadros
    +layers: LoopLayer[]
    +redo: LoopLayer[]
    +nextN, nextRec
  }
  class LoopLayer {
    +id, n, file, createdAt
    +gain: 0 a 1,5
    +muted, solo, peak
    +timbre: nome + PatchDump
    +src: LayerSource
  }
  class LayerSource {
    +take: rec_n.wav
    +takeStartNs, takeFrames, takeEndNs
    +heard: posição e instante
    +delayMs, nudgeMs, punchNs
    +output, outputLabel, calibrated
  }

  Library "1" *-- "*" Preset
  Preset --> PatchDump
  MusicLibrary "1" *-- "*" Song
  Song ..> PatchDump : timbre
  Prefs "1" *-- "*" SyncDelay
  AmpBackup "1" *-- "4" BackupChannel
  BackupChannel --> PatchDump
  Take "1" -- "1" SyncFile
  Take "1" -- "0..1" VideoInfo
  SyncFile ..> PatchDump : timbre
  SyncFile ..> Song : song.id
  SyncFile ..> SyncDelay : output
  LoopSession "1" *-- "*" LoopLayer
  LoopLayer --> LayerSource
  LoopLayer ..> PatchDump : timbre
```

## 2. Formatos

### `presets.json`

Biblioteca de presets (`src/amp/presets.ts`, `presetStore.ts`).

```json
{
  "v": 1,
  "view": "grid",
  "presets": [
    { "id": "lq3x8k2ab", "name": "Crunch base", "tag": "Crunch", "created": 1765200000000,
      "from": "A: CH1", "dump": { "20 00 00 00": [66, 97, 115, 101, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32], "...": [] } }
  ]
}
```

- `tag`: `Limpo`, `Crunch`, `Lead`, ou `Canal` para presets copiados dos canais do amp.
- Nome limitado ao que o amp aceita: 16 caracteres ASCII (`cleanName` tira acentos).
- Arquivo ilegível ou com presets inválidos: antes de sobrescrever, guarda uma cópia
  `presets-estragado-<ms>.json`. Se nem a cópia der certo, o app não sobrescreve (o que for guardado fica só
  na memória).

### `musicas.json`

Biblioteca de backing tracks (`src/player/library.ts`, `musicStore.ts`). `{ "v": 1, "songs": [Song...] }`.
`file` é o nome do áudio importado em `files/music/` (chave no módulo nativo); trechos cortados são músicas
novas com `file` = `corte_<ms>.wav` e `mime` `audio/wav`. Campos novos
(`tempoRange`, `timbre`) só aparecem quando existem. `loop` e `beatFrame` estão em quadros de 48 kHz.

### `prefs.json`

Preferências (`src/prefs/model.ts`). Estado único no app (`useSyncExternalStore`).

```json
{
  "reduceMotion": "system",
  "realNames": false,
  "videoQuality": "720p",
  "syncDelays": {
    "bluetooth:Nome do fone": { "delayMs": 212, "spreadMs": 4.1, "at": 1765200000000, "label": "Fone Bluetooth (Nome do fone)", "mode": "captador" }
  }
}
```

A chave de `syncDelays` é `tipo:nome` da saída de áudio (`outputKey`): cada fone Bluetooth tem o seu atraso.
`delayMs` aceito entre −200 e 1000.

### `routine.json`

Progresso da rotina de estudo (`src/routine/model.ts`).

```json
{
  "v": 1,
  "today": "B",
  "plan": { "key": 4, "scale": "maior", "mode": "dorico", "dayD": true, "scaleShapes": ["E", "G"], "chordShapes": ["C", "D"], "stringGroup": 0, "twoStrings": 0 },
  "bpm": { "A1": 80, "B2": 72 },
  "log": [ { "date": "2026-12-08", "day": "A", "minutes": 31, "done": ["A1", "A2", "A3"] } ]
}
```

`today` segue o ciclo `A → B → C → D → L` (`D` = pentatônica e modos, só se `plan.dayD`; `L` = livre).
`scale` = escala da semana (`maior`, `menor`, `penta-maior`, `penta-menor`, `blues` ou um modo); `mode` = modo do
dia D (`lidio`, `jonio`, `mixolidio`, `dorico`, `eolio`, `frigio`, `locrio`). `bpm` guarda o BPM por exercício.

### Backup do amp: `backups/katana-backup_AAAA-MM-DD_HH-MM.json`

```json
{
  "kind": "katana-backup",
  "v": 1,
  "createdAt": 1765200000000,
  "model": "KATANA-50",
  "channels": [ { "patch": 1, "label": "A: CH1", "name": "Base", "dump": { "...": [] } } ],
  "system": [ { "addr": "10 00 18 00", "data": [0, 1, 0] } ]
}
```

- Ler é só RQ1; um canal que falhar faz o backup inteiro falhar (backup pela metade engana).
- Restaurar: configurações por DT1 direto, canais com `loadDump` + `savePatch` (PATCH_WRITE). Antes de
  restaurar o app guarda um backup automático do estado atual.
- `parseBackup` confere `kind`/`v`, canais graváveis, dumps completos e cada bloco SYSTEM com o tamanho
  conhecido. **Não testado no amp.**

### Tomada: `take_AAAAMMDD_HHMMSS.sync.json` (v2)

Acompanha toda tomada (`SyncFile` em `src/player/usePlayAlong.ts`). Escrito pelo JS via
`KatanaUsb.writeSyncFile` (o nativo só aceita esse sufixo e `.video.json`).

| Campo | Significado |
|---|---|
| `version` | 2 (toda tomada tem um; v1 era só das tomadas com música) |
| `startedAt` | hora de parede do início (ms) |
| `timbre` | patch inteiro lido do amp ao gravar (`{ name, dump }`), para "Usar este timbre" |
| `song` | `{ id, file, title }` da música, ou `null` se ela não tocou |
| `delayMs`, `calibrated`, `output`, `outputLabel` | atraso usado e de qual saída |
| `nudgeMs` | ajuste fino de ouvido (+ = música mais tarde no mix) |
| `pitch`, `pitchEnd` | tom no início e no fim (diferentes = não mistura) |
| `startNs`, `endNs`, `frames` | relógio da tomada em `CLOCK_MONOTONIC` |
| `musicStartFrame`, `playingFraction`, `speeds`, `jumps`, `mixProblem` | resumo de `takeMap` |
| `log` | âncoras do relógio do player em volta da tomada (`ns`, `frame`, `speed`, `flags`), para refazer o mapa com outro atraso |

### Tomada com vídeo: `.video.json` (v1)

`VideoInfo` em `src/video/videoSync.ts`: `cam` (nome do `_cam.mp4`), `offsetMs` (D = tempo do vídeo em que a
tomada começa), `method` (`som` ou `relógio`), `confidence`, `guessMs`, `from` (`progresso` ou `chamada`),
`facing` (`front`/`back`), `mute` (sem microfone), `callNs`, `videoStartEstNs`, `takeStartNs`. Serve para
refazer o MP4 com outro áudio na exportação.

### `session.json` do looper

`LoopSession` em `src/looper/model.ts`:

```json
{
  "version": 1,
  "createdAt": 1765200000000,
  "settings": { "mode": "bars", "bpm": 100, "beatsPerBar": 4, "bars": 4, "metronome": true, "countIn": true, "clickVolume": 0.7 },
  "length": 115200,
  "layers": [
    { "id": "l1", "n": 1, "file": "layer_l1.wav", "createdAt": 1765200000000, "gain": 1, "muted": false, "solo": false,
      "timbre": null, "peak": 0.42,
      "src": { "take": "rec_1.wav", "takeStartNs": 0, "takeFrames": 0, "takeEndNs": 0, "heard": [0, 0, 115200, 0],
               "delayMs": 210, "nudgeMs": 0, "punchNs": null, "output": "bluetooth:Nome do fone", "outputLabel": "Fone Bluetooth", "calibrated": true } }
  ],
  "redo": [],
  "nextN": 2,
  "nextRec": 2
}
```

Limites aplicados na leitura: BPM 30–300, 1–12 tempos por compasso, 1–64 compassos, ganho 0–1,5; o nome do
arquivo da camada precisa casar com `^[\w.-]+\.wav$`.

### Áudio

| Arquivo | Formato |
|---|---|
| `take_*.wav` | WAV float 32 (`WAVE_FORMAT_IEEE_FLOAT` com chunk `fact`), 48 kHz, 2 canais (ou 4 no layout `quad`) |
| `take_*_seco.wav` | idem, mono (canal 3) |
| `take_*_mix.wav` | WAV PCM 16 bits estéreo 48 kHz com dither |
| `layer_<id>.wav` | WAV float 32 estéreo 48 kHz, exatamente `length` quadros |
| `rec_<n>.wav` | WAV float 32 estéreo (tomada crua do looper) |
| cache de música | WAV PCM 16 bits estéreo 48 kHz |
| exportação | WAV 16 bits, M4A (AAC-LC 192 kbps) ou MP4 (vídeo copiado + AAC) |
