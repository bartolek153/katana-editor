# Architecture

Engineering view of **Katana Editor**: an Android app (Expo / React Native, TypeScript) that talks to the BOSS
Katana-50 Gen 3 amplifier over USB, edits the patch the way BOSS Tone Studio (BTS) does, records the audio the amp
sends over the same cable and offers practice tools (backing track, looper, tuner, routine).

> Protocol details in [protocol.md](protocol.md); audio in [audio.md](audio.md); looper in
> [looper.md](looper.md); file formats in [data.md](data.md); the optional cloud backend in
> [backend-deploy.md](backend-deploy.md) and [backend-data.md](backend-data.md).

## 1. Constraints that shaped the design

| Constraint | Consequence |
|---|---|
| The amp is a **USB class `FF`** device (vendor-specific), neither USB-MIDI nor USB Audio class compliant | Android does not expose it as MIDI nor as a sound card. The app opens the device directly through `UsbManager` (its own native module). |
| Android's USB API (Java/Kotlin) **cannot do isochronous transfers** | Audio capture uses **libusb in C (NDK)** on the same file descriptor (fd) that Kotlin opened (`libusb_wrap_sys_device`). |
| MIDI and audio share **the same USB connection** | A single native module (`katana-usb`) handles both; the MIDI interface (3) belongs to Kotlin (synchronous bulk), the audio ones (1/2) to libusb. |
| The phone has **one USB-C port** (taken by the amp) | The backing track goes to **Bluetooth headphones** (or the phone's speaker); the guitar comes out of the amp's speaker. The headphone latency has to be compensated in the recording. |
| Expo Go does not load native modules | The app runs as a *development build* / its own APK; without the module (Expo Go) it falls back to the **simulated amp** (`MockTransport`). |
| Personal use, at home, landscape screen | No store. Everything works from files on the phone; the cloud backend is optional (empty addresses = 100 % local). Landscape in both directions (`sensorLandscape`, plugin `withSensorLandscape.js`), because Expo's `"orientation": "landscape"` locks a single side. |

## 2. Layers

```mermaid
flowchart TB
  subgraph UI["Screens (src/screens, src/ui)"]
    Pedals["PedalsScreen<br/>top bar + tabs"]
    Eq["EqTab"]
    Presets["PresetsTab"]
    Studio["StudioScreen<br/>Takes | Looper"]
    Rotina["RoutineScreen"]
    Settings["SettingsScreen<br/>modal"]
  end

  subgraph Hooks["State hooks (React)"]
    useKatana["useKatana<br/>amp/state.ts"]
    useSystem["useSystem<br/>amp/system.ts"]
    usePresets["usePresets<br/>amp/presetStore.ts"]
    useRecorder["useRecorder<br/>audio/"]
    usePlayer["usePlayer / useMusicLibrary<br/>player/"]
    usePlayAlong["usePlayAlong<br/>player/"]
    useLooper["useLooper<br/>looper/"]
    useTakeVideo["useTakeVideo<br/>video/"]
  end

  subgraph Pure["Pure logic, tested with node:test"]
    protocol["protocol/<br/>sysex, usbMidi, params, katana"]
    ampLogic["amp/<br/>client, patch, save, backup, systemModel, eqModel"]
    sync["player/<br/>clock, clockFit, takeSync, calibration, trainer"]
    loopLogic["looper/<br/>model, machine, align"]
    misc["video/videoSync, routine/model, tuner/notes, prefs/model, cloud/"]
  end

  subgraph Transport["Transport (src/transport)"]
    UsbT["UsbTransport"]
    MockT["MockTransport<br/>simulated amp"]
  end

  subgraph Native["Native modules (app/modules)"]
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

Rules that hold across the code:

- **Pure logic kept apart from React/Android.** Everything that computes something (SysEx, address map, clock
  alignment, looper schedule, file validation) lives in pure functions with tests (`*.test.ts`). The hooks only wire
  those functions to screen state and to the native modules. The same goes for native code: `audio_core.c` (no
  libusb/JNI), `Timeline.kt`, `Mix.kt`, `MusicRender.kt`, `LayerMixer.kt`, `LoopFiles.kt`, `Tempo.kt`, `VideoSync.kt`
  are tested on the PC.
- **The amp is the source of truth for the sound.** The app does not keep its own copy of the patch: it reads from
  the amp on connect and whenever the amp notifies a change, and writes each adjustment immediately (DT1).
- **Dangerous writes behind a switch.** `PATCH_WRITE_ENABLED` (`protocol/katana.ts`) turns "Save to channel" off; the
  app only writes to the 4 visible channels (`WRITABLE_PATCHES`).

## 3. Components

```mermaid
flowchart LR
  subgraph JS["JavaScript"]
    App["App.tsx<br/>picks USB or simulated"]
    AmpClient["AmpClient<br/>RQ1/DT1 queue, notifications,<br/>spacing like BTS"]
    Parser["UsbMidiParser / packSysEx"]
    Rec["useRecorder"]
    PA["usePlayAlong<br/>takeMap, sync.json, mix"]
    LP["useLooper<br/>schedule + cutting"]
  end

  subgraph KUSB["katana-usb"]
    KUsbModule["KatanaUsbModule.kt<br/>permission, interface 3,<br/>bulk 0x84 reader thread"]
    AudioCapture["AudioCapture.kt<br/>interface 2, files, events"]
    JNI["katana_audio.c<br/>libusb, USB thread,<br/>writer thread"]
    Core["audio_core.c<br/>SPSC ring, WAV, meter, clock"]
    TunerC["tuner.c<br/>YIN"]
  end

  subgraph KPL["katana-player"]
    PlayerModule["KatanaPlayerModule.kt"]
    Engine["PlayerEngine<br/>audio thread"]
    Decoder["Decoder + Resampler"]
    Sonic["Sonic<br/>speed and pitch"]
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

- `KatanaUsbModule.kt`: finds the `0582:02F0` device, asks for permission, claims **interface 3 alt 0** (bulk OUT
  `0x03` / IN `0x84`), runs a reader thread that hands each transfer to JS (`onData`) and reports the amp being
  plugged/unplugged (`onStatus`). USB-MIDI packing is done in JS (`src/protocol/usbMidi.ts`). If a write fails it
  tries to unstick: `CLEAR_FEATURE(ENDPOINT_HALT)` on both endpoints and alt 1 → alt 0, then retries once, with
  diagnostics in the error message.
- `AudioCapture.kt` + `KatanaAudio.kt`: forcibly claims interface 2 (detaches the kernel's `snd-usb-audio`), calls
  the C code, manages the `gravacoes/` folder, repairs WAVs with a stale header, reads/writes the side files
  (`.sync.json`, `.video.json`) and emits `onAudioLevel` (50 ms), `onAudioStatus` and `onTuner`.
- `katana_audio.c`: libusb on Kotlin's fd; a **USB thread** (8 transfers × 32 isochronous packets in flight) only
  copies frames into the ring; a **writer thread** measures levels, writes the WAV and feeds the tuner.
- `audio_core.c`: core that is testable on the PC (lock-free 4 MiB SPSC ring ≈ 5.4 s, float 32 WAV, meter, repair,
  per-frame clock on `CLOCK_MONOTONIC`).
- `native/tuner/` (C99, linked by `katana-usb`'s `CMakeLists.txt` with `add_subdirectory`): tuner on channel 3 (dry
  guitar).

### 3.2 `katana-player` (Kotlin)

- Imports audio (file picker or "Share" from another app), decodes any format Android can open (`MediaExtractor` +
  `MediaCodec`), converts to **48 kHz stereo** (polyphase sinc resampler with a Kaiser window) and keeps a 16-bit WAV
  cache.
- `PlayerEngine`: its own audio thread writing to `AudioTrack` (10 ms blocks): A–B loop, Sonic (speed 50–150 % and
  pitch ±6 semitones, only when not 100 % / 0), volume, click. It records **clock anchors** (`System.nanoTime`, song
  frame, speed) ~30 times per second.
- Looper mode: instead of the song, `LayerMixer` sums N layers in a loop.
- Take/song mix (`Mix.kt` + `MusicRender.kt`), BPM (`Tempo.kt`), video (`TakeVideo.kt` + `VideoSync.kt`), export (AAC
  via `MediaCodec`, Share via `FileProvider`, Save via `MediaStore`).
- `sonic/Sonic.java`: the Sonic library (WSOLA) embedded in the module.

### 3.3 Cloud (`src/cloud/`, optional)

The app talks to the Go backend on AWS only through its HTTPS API: login with Cognito (PKCE, tokens in
expo-secure-store), preset sync with an offline queue, take uploads straight to S3 with pre-signed URLs, Instagram
posts and bug/idea reports (log ring + screenshot). See [backend-deploy.md](backend-deploy.md).

## 4. Deployment

```mermaid
flowchart LR
  Guitarra(["Guitar"]) -- "1/4 inch cable" --> Amp

  subgraph Amp["BOSS Katana-50 Gen 3<br/>USB 0582:02F0"]
    I1["Interface 1<br/>audio playback, iso OUT 0x0D"]
    I2["Interface 2<br/>audio capture, iso IN 0x8E<br/>4 channels float 48 kHz"]
    I3["Interface 3<br/>MIDI, bulk 0x03 / 0x84"]
    Falante["Amp speaker"]
  end

  subgraph Phone["Android phone"]
    AppNode["Katana Editor<br/>com.katanaeditor.app"]
    FS[("App files<br/>filesDir, cache, gravacoes")]
  end

  Fone(["Bluetooth headphones<br/>or phone speaker"])
  Cloud(["Backend on AWS<br/>(optional)"])

  I3 <-- "SysEx over USB-MIDI" --> AppNode
  I2 -- "isochronous, libusb" --> AppNode
  AppNode --> FS
  AppNode -- "A2DP: backing track, loop, click" --> Fone
  AppNode -. "HTTPS" .-> Cloud

  subgraph PC["Linux PC (development)"]
    Py["tools/katana.py / tools/katana_gui.py<br/>ALSA raw MIDI"]
    Usbmon["usbmon + tools/usbmon_sysex.py"]
  end
  PC -. "USB, when the amp is not on the phone" .-> Amp
```

- Interface 1 (playback to the amp) is not used by the app.
- The phone does not charge while the amp is on its USB-C port; during tests `adb` runs over Wi-Fi.

## 5. Concurrency and real time

| Where | Threads | Care taken |
|---|---|---|
| MIDI (JS) | 1 promise queue in `AmpClient` | Reads and writes share the queue (a reply never crosses another request). Each send is spaced by `bytes/3125 s + 20 ms`, like BTS. Knobs: at most 1 write every 40 ms per address. |
| MIDI (Kotlin) | bulk reader thread; synchronous write under `writeLock` | `open`/`close` serialized (`openLock` in Kotlin and the `inOrder` queue in `UsbTransport`), so a reconnection does not tear down the new connection. |
| Capture (C) | USB thread (audio priority if the system allows) → SPSC ring → writer thread | The libusb callback neither allocates nor does IO. A full ring counts `lostFrames` instead of blocking. |
| Player (Kotlin) | `PlayerEngine` audio thread; executor for mix/export | Commands served within ≤ 10 ms (non-blocking write). `LayerMixer` swaps the whole layer list (copy on write) and applies 10 ms ramps. |
| Shared clock | `CLOCK_MONOTONIC` everywhere | Capture stamps frames with `clock_gettime(CLOCK_MONOTONIC)`; the player uses `System.nanoTime()` (the same clock on Android); the camera is aligned through progress events measured with `KatanaPlayer.nowNs()`. |

## 6. Recorded decisions

1. **React Native with Expo** (SDK 58, RN 0.88), without Expo Router (one screen with its own tabs). Landscape UI,
   dark theme, blue accent.
2. **USB-MIDI packing in JS**: native code only moves bytes; the SysEx parser and its tests live in TypeScript,
   checked byte by byte against the BTS capture.
3. **Parameter map taken from BTS itself**: the BTS `.exe` carries its HTML/JS interface in a ZIP; Python scripts
   extract the address map and the editing model into `app/src/data/` (see the README, tools).
4. **libusb inside the app** with `UsbManager`'s fd (no root, no device discovery). Do not use libusb's
   *auto-detach* (it causes `EBUSY` when Kotlin already claimed the interface).
5. **Continuous capture while the Studio tab is open**; recording only turns writing on/off (no gaps, with a 3 ms
   ramp).
6. **Float 32 WAV** for recordings (the amp's exact samples); 16-bit / AAC only on export.
7. **Shared clock + calibration** instead of trying to measure the Bluetooth latency in real time.
8. **JSON files on the phone** (presets, songs, preferences, routine, backups) with tolerant reading (an invalid
   field falls back to its default; a broken item is dropped without taking the rest down) and atomic replacement
   where losing data would hurt (presets, backups, generated WAV/MP4).
9. **Simulated amp** (`MockTransport`): memory per address, patch switch/write and the SYSTEM region, to build
   screens without the amp and for the tests.
10. **Optional cloud backend in Go on AWS**, set up by hand (no Terraform): the app keeps working offline and the
    cloud only adds sync, backup and publishing.
