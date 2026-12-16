# Audio: capture, play along, mix, video, tuner and BPM

Code: `app/modules/katana-usb/android/src/main/cpp/` (capture), `app/modules/katana-player/` (player, mix, video,
BPM), `app/native/tuner/` (tuner), `app/src/{audio,player,video,tuner}/` (JS logic).
Plan and results of the validation tests: [`docs/plans/RECORDING_PLAN.md`](plans/RECORDING_PLAN.md).

## 1. What the amp sends over USB

| Item | Value |
|---|---|
| Interface / endpoint | 2, alt 1, isochronous IN `0x8E`, 1 packet per microframe (8000/s), 96–112 bytes (6–7 frames) |
| Format | **48 kHz, float32, 4 interleaved channels** |
| Channels 1/2 | processed sound (with effects), stereo |
| Channels 3/4 | dry guitar (DI), duplicated mono, ~9–18 dB lower |

Android does not expose the amp as a sound card (class `FF`) and the Java USB API cannot do isochronous transfers, so
capture is done with **libusb** (NDK) on `UsbManager`'s fd. Measured on the device: 10 min at 48 000.5 Hz without
losses with the editor in use.

## 2. Capture pipeline

```mermaid
flowchart LR
  subgraph USB["USB thread - katana_audio.c"]
    X["8 isochronous transfers<br/>× 32 packets in flight"] --> CB["libusb callback<br/>only copies frames"]
    CB --> MT["ac_engine_mark_time<br/>CLOCK_MONOTONIC"]
  end
  CB --> Ring[("lock-free SPSC ring<br/>4 MiB ≈ 5.4 s")]
  subgraph W["writer thread"]
    Rd["reads from the ring"] --> Meter["meter<br/>peak, RMS, clips"]
    Rd --> Tap["tap"]
    Rd --> Wav["float 32 WAV<br/>when recording, with a 3 ms ramp"]
  end
  Ring --> Rd
  Tap --> Tuner["C tuner<br/>channel 3"]
  Wav --> Files[("take_....wav<br/>take_..._seco.wav")]
  Meter --> Ev1["onAudioLevel every 50 ms<br/>+ CPU and battery every 1 s"]
  Tuner --> Ev2["onTuner ~20/s"]
  Wav --> Ev3["onAudioStatus<br/>recording start and end"]
```

- **Continuous capture** while the Studio tab is open; "Record" only turns writing on/off (it starts on the next
  block, without gaps).
- Layouts: `stereo` (channels 1/2), **`stereo+dry`** (default: stereo + a mono `_seco.wav` from channel 3) and
  `quad` (4 raw channels, for diagnostics).
- **Recoverable**: the WAV header is rewritten every 1 s recorded, writing straight to the fd; if the app dies,
  `listRecordings` repairs the header. The end of a recording has a reason: `user`, `device` (amp unplugged), `io`,
  `limit` (4 GB WAV, ~3 h stereo), `capture`.
- A full ring does not block the USB thread: it counts `lostFrames`.

### 2.1 Capture clock

Every captured frame gets a time on `CLOCK_MONOTONIC`: after each transfer the USB thread records (now − frame
index / rate); over 1 s windows the **smallest** value is kept (the one that arrived with the least delay). A
recording returns `startNs` (1st frame) and `endNs` (end of the last one). `katana-player` uses `System.nanoTime()`,
which on Android is the same clock. This is the basis of every alignment below.

## 3. Backing-track player

```mermaid
flowchart LR
  Src["imported file<br/>MP3, M4A, OGG, FLAC, WAV, MP4..."] --> Dec["Decoder<br/>MediaExtractor + MediaCodec"]
  Dec --> Res["Polyphase resampler<br/>Kaiser sinc, ~90 dB"]
  Res --> Cache[("16-bit WAV cache<br/>48 kHz stereo")]
  Cache --> AB["A-B loop"]
  AB --> Son{"speed ≠ 100 %<br/>or pitch ≠ 0?"}
  Son -- "yes" --> Sonic["Sonic WSOLA<br/>480-frame blocks"]
  Son -- "no" --> Vol["volume with ramp"]
  Sonic --> Vol
  Vol --> Click["click<br/>song BPM and beat 1"]
  Click --> AT["float AudioTrack<br/>10 ms blocks"]
  AT --> Out(["BT headphones / speaker"])
  AT -. "getTimestamp ~30/s" .-> Log[("ClockLog<br/>ns, frame, speed, flags")]
```

- **Clock anchor**: "at time `ns`, song frame `frame` was coming out of the headphones", with the speed of that
  stretch; flags `PRECISE` (came from `AudioTrack.getTimestamp`) and `JUMP` (seek, loop).
- `Timeline.kt` does the accounting between source position, Sonic input and `AudioTrack` output, subtracting
  Sonic's internal delay (`bufferedInputFrames`).
- `getOutputInfo` reports the output type (Bluetooth, speaker...) and the reported/measured latencies.
- `clockFit.ts` fits each continuous stretch with a **line** (least squares, outliers removed): measured on the
  phone, residual ~2.7 ms and drift ~10 ppm on BT headphones.

## 4. Playing along and recording

The guitarist hears the song on the headphones and plays; the capture records what comes out of the amp. The sample
captured at time `t` was played while hearing the song frame that came out at `t − delay`, where **delay** is the sum
of what the clock cannot see (Bluetooth that does not report correctly, capture latency, the player's own habit).
It is **calibrated per audio output** and stored in `prefs.json` (`syncDelays`).

```mermaid
sequenceDiagram
  autonumber
  actor G as Guitarist
  participant S as StudioScreen / usePlayAlong
  participant U as katana-usb
  participant P as katana-player
  participant A as Katana

  G->>S: Record, with the song on
  S->>U: startRecording()
  U-->>S: WAV path
  par in parallel
    S->>A: RQ1 of the whole patch - the take's tone
  and
    S->>P: play() - the song plays on the headphones
  end
  G->>A: plays along
  A->>U: isochronous audio, stamped on CLOCK_MONOTONIC
  G->>S: Stop
  S->>U: stopRecording()
  U-->>S: startNs, endNs, frames
  S->>P: pause() + getClockLog(since the start)
  S->>S: takeMap(log, startNs, endNs, frames, delay)
  S->>U: writeSyncFile - take.sync.json v2
  S->>P: mixTake(take, song, map, speeds, semis)
  P-->>S: take_mix.wav
```

### 4.1 `takeMap`

Samples the alignment every 5 ms (240 frames) and keeps only the points where the song stops moving together
(jump, pause, speed change): `[takeFrame, songFrame, ...]` (−1 = song stopped) + the speed at each point. It also
computes the fraction played, jumps and speeds seen. The mix is blocked only if the song did not play or if the
**pitch** changed in the middle of the take (pitch is not in the clock; `pitchEnd`).

### 4.2 Calibration

| Mode | How | Measures |
|---|---|---|
| `captador` (pickup) | headphones touching the guitar pickup; 40 clicks at 120 BPM | only the devices (headphones + capture), no human reaction |
| `tocar` (play) | muted note together with the click; 4 count-in + 8 at 90 BPM | includes the player's habit |
| `ouvido` (by ear) | fine adjustment of a take (`nudgeMs`) carried to the output with "Use on headphones" | what sounds right |

`detectOnsets` finds attacks in the dry channel's envelope (1 ms blocks); `estimateDelay` pairs clicks with notes
and takes the median. In "play" mode the delay varied 56–157 ms between runs (human reaction), which is why the
pickup mode exists.

### 4.3 Mix with speed and pitch

`Mix.kt` reads the take (float 32) and the song following the map: between two points of the same stretch it
interpolates (absorbing the drift between clocks); after a jump it follows the speed of the point. With speed ≠ 1 or
pitch ≠ 0, `MusicRender.kt` runs the song through **the same Sonic as the player** (480-frame blocks, 100 ms
pre-roll, restarting at jumps) and subtracts Sonic's delay with the player's own estimate, so the song enters the mix
where the clock says it played. Residual error = that of WSOLA itself (tests: mean < 0.6 ms, max ~3 ms on dry
clicks). Output: 16-bit stereo WAV with dither, song at −6 dB.

### 4.4 Export

```mermaid
flowchart LR
  T["take"] --> C{"content"}
  C -- "mix, level 0-100 %" --> M["mixTake"]
  C -- "guitar only" --> G["take.wav"]
  C -- "dry" --> D["take_seco.wav"]
  M --> F{"format"}
  G --> F
  D --> F
  F -- "16-bit WAV" --> W["cache/export"]
  F -- "M4A AAC-LC 192 kbps" --> E["MediaCodec"] --> W
  F -- "MP4 video" --> V["muxVideo"] --> W
  W --> Sh["Share<br/>FileProvider"]
  W --> Sv["Save<br/>MediaStore: Music or Movies / Katana Editor"]
```

MP3 is not offered (Android has no MP3 encoder). The `cache/export` folder is cleaned on every export (files older
than 24 h).

## 5. Camera video

With "Video" on, `expo-camera` (CameraX) records `<take>_cam.mp4` **with the microphone**; the microphone is only
used for alignment and does not go into the final video.

```mermaid
sequenceDiagram
  autonumber
  participant J as useTakeVideo
  participant Cam as expo-camera
  participant U as katana-usb
  participant P as katana-player

  J->>Cam: recordAsync() - stores callNs
  Cam-->>J: progress events - arrival stamped with nowNs
  J->>U: startRecording() on the 1st event, up to 2 s
  Note over J: stopping the take stops the camera
  J->>U: adoptCameraFile - take_cam.mp4
  J->>J: searchWindow: clock guess + window -0.3 / +0.8 s
  J->>P: alignVideo(cam, take.wav and take_seco.wav, window)
  P-->>J: offsetMs, confidence
  J->>J: chooseVideoOffset: sound if confidence ≥ 0.12, else clock
  J->>U: writeSyncFile - take.video.json
  J->>P: muxVideo(cam, take_mix.wav, take_video.mp4, D)
```

- **Clock** (coarse): each progress event says "I have recorded d s" and reaches JS after the moment it refers to;
  `min(arrival − d)` is the best guess of the 1st frame (plus ~50 ms of typical latency). Expected error: tens to
  hundreds of ms.
- **Sound** (fine): `VideoSync.kt` correlates the onset function (rise in dB energy, 1 ms blocks) of the microphone
  with those of the take and of the dry track. On the JVM with a simulated room: error < 0.3 ms, confidence ~0.4
  (another take ~0.01). Real precision is limited by the audio×video sync of the camera's own MP4 (±1 frame).
- `muxVideo`: video copied without re-encoding from a keyframe + AAC audio shifted by D.
- **None of this has been tested on the phone yet.**

## 6. Tuner

```mermaid
flowchart LR
  In["channel 3 - dry<br/>48 kHz"] --> F1["DC + 2 kHz low-pass"]
  F1 --> Dn["decimation to 12 kHz"]
  Dn --> Y["YIN<br/>60 ms frame, 50-1400 Hz"]
  Y --> Ref["refinement at 48 kHz<br/>low-pass at 1.25 × f0"]
  Ref --> Gate{"level above -65 dBFS<br/>with hysteresis?"}
  Gate -- "no" --> Off["inactive"]
  Gate -- "yes" --> Conf["confirmed over 2 analyses<br/>smoothing in cents"]
  Conf --> Note["note with hysteresis<br/>nearest string"]
  Note --> Ev["onTuner ~20/s"]
```

- Runs in C on the capture's writer thread (`tuner_t` ≈ 74 KB, no allocation); only the result goes to JS.
- Configurable: A4 430–450 Hz, tuning (strings as MIDI notes; empty = chromatic), `fmin` (4 semitones below the
  lowest string of the chosen tuning).
- Synthetic tests (`npm run test:tuner`): 90 notes, max error 0.77 cent, no octave errors, ±3 cents in ~113 ms.
  **Tested on the amp with the guitar: OK.** Known limit: a power chord reads the common periodicity, one octave
  below the root (monophonic tuner).

## 7. BPM and speed trainer

`Tempo.kt` (`KatanaPlayer.analyzeTempo`), on the decoded song:

1. Onset strength every 10 ms: energy in the lows (< ~150 Hz) and highs (> ~2 kHz), in log, rises only.
2. Period: autocorrelation between 60 and 200 BPM weighted around 120 BPM and reinforced by twice the period (avoids
   half time / double time), interpolated peak.
3. Phase: the grid that collects the most onsets; `beatFrame` = the frame of one beat.
4. Over 20 s windows: median of the reliable ones and refinement only over the stretch that matches (±3 %);
   `tempoRange` stores the range when the song changes tempo.

A song without BPM is analyzed by itself when it loads; Practice has "Detect BPM" and "Beat 1 here".

### 7.1 Trimming the backing track

From the Practice sheet you can cut a section of the song (`useMusicLibrary().trim` →
`KatanaPlayer.trimSong(file, a, b)`, 48 kHz frames, at least 1 s). Native code reads the decoded cache, applies
10 ms ramps at the cut ends and writes `files/music/corte_<ms>.wav` (16-bit 48 kHz stereo WAV, via `.part` + rename),
also copying it to the cache (no need to decode again). The cut joins the library as a **new song**
(`trimmedSong`): title with the section ("Title (1:30–2:45)"), same BPM, beat 1 and A–B loop shifted to the new start
(the loop is kept only if it fits), same tone. The original does not change.

### 7.2 Speed trainer and song tone

The **speed trainer** (`player/trainer.ts` + `useSpeedTrainer`) plays the A–B loop starting at X %, raising it by
Y % every N passes up to the target (a pass is detected when the position goes back to the loop start).

The **song tone** (whole patch stored in `Song.timbre`) is loaded into the amp (`loadDump`, without saving to a
channel) once when the song is loaded.
