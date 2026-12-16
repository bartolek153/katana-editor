# Layer looper

Studio → **Takes | Looper** selector. It works like a looper pedal: the first layer sets the loop, the following ones
record one pass each, on top. The loop plays on the phone (headphones/speaker) and the guitar comes out of the amp;
the USB capture records the guitar and the app cuts each pass into an aligned layer.

Code: `app/src/looper/` (`model.ts`, `machine.ts`, `align.ts`, `useLooper.ts`), `app/src/screens/LooperView.tsx`,
`katana-player`: `LayerMixer.kt`, `LoopFiles.kt`, looper mode of `PlayerEngine`.
**Status: builds and passes the PC tests; not tested on the phone yet.**

## 1. Concepts

| Term | Meaning |
|---|---|
| `L` (length) | loop length in 48 kHz frames |
| pass | one heard run through the loop; counted by the player (`looperInfo().pass`, `wrapNs`) |
| layer | float 32 stereo WAV of exactly `L` frames, summed by `LayerMixer` |
| raw take | `rec_<n>.wav`: continuous capture recording while a layer is armed/recording |
| arm | REC with the loop playing: the layer records the **next pass** |
| Stop (punch) | the current pass's layer ends right there; armed ones are canceled |

Modes:

- **Bars**: `L = floor(bars × beats × 48000 × 60 / BPM)`. Optional metronome and a 1-bar count-in (the player starts
  on beat 1 of the last bar, `countInStart`, and the click plays only during the count-in pass with
  `setClickPasses`).
- **Free**: the 1st REC opens, the 2nd REC closes; `L` = the time between them (at least 0.5 s). The loop starts
  playing in the timing of whoever closed it (`freeStartFrame`).

## 2. State machine

The states below are derived in `useLooper` (loop length, `firstFree`, the `Plan` schedule and
`looperInfo().playing`); there is no single enum in the code.

```mermaid
stateDiagram-v2
  [*] --> NoLoop

  state "No loop - L = 0" as NoLoop
  state "Count-in - 1 bar" as CountIn
  state "Recording the 1st pass" as First
  state "Free, open - recording" as FreeOpen
  state "Playing" as Playing
  state "Layer armed" as Armed
  state "Recording layer" as Recording
  state "Recording + next queued" as Queued
  state "Paused" as Paused

  NoLoop --> CountIn: REC, bars with count-in
  NoLoop --> First: REC, bars without count-in
  NoLoop --> FreeOpen: REC, free mode
  CountIn --> First: pass 1 starts
  FreeOpen --> Playing: REC closes, cuts the 1st layer
  FreeOpen --> Paused: Stop closes without playing
  First --> Playing: end of pass, layer joins the loop
  First --> Playing: Stop, layer ends there
  Playing --> Armed: REC
  Armed --> Recording: next pass starts
  Armed --> Playing: Stop cancels
  Recording --> Queued: REC
  Queued --> Recording: end of pass, layer joins and the next starts
  Recording --> Playing: end of pass, layer joins
  Recording --> Playing: Stop
  Queued --> Playing: Stop, the queued one is canceled
  Playing --> Paused: Stop
  Paused --> Playing: Play
  Paused --> CountIn: REC, bars with count-in
  Paused --> Recording: REC, without count-in
```

Notes:

- REC with a layer already armed is ignored (Stop cancels the armed one).
- If the loop stops by itself (another app took the audio, background) with an open layer, it is treated as Stop.
- Leaving the Looper/Studio or going to the background: Stop on the open layers, cut what was recorded, close the
  take and unload looper mode (`unload`). A free loop that is still open is discarded.

## 3. Schedule (`machine.ts`)

`Plan.pending` is the list of pending layers (`id`, `pass`, delay at arming time, `endNs`, `punchNs`):

| Function | Effect |
|---|---|
| `arm` | schedules a layer for the pass after the current one (or after the last queued one) |
| `onPass(pass, wrapNs)` | pass `pass` was heard starting: layers of earlier passes get their `endNs` |
| `punch(nowNs, pass)` | the current pass's layer ends now; future ones are canceled |
| `dueCuts(nowNs)` | layers ready to cut: `nowNs ≥ endNs + delay + 300 ms` (capture is still arriving) |
| `lastCut` | after this cut the raw take can be closed |

A 40 ms timer in `useLooper` reads `looperInfo()`, calls `onPass`, fires the due cuts (queued) and closes the take
when nothing is pending.

## 4. Aligning a pass (`align.ts`)

```mermaid
flowchart LR
  Log["Player ClockLog<br/>each pass = a jump"] --> Fit["fitClock<br/>lines per stretch"]
  Fit --> Find["findPass<br/>stretch starting near frame 0<br/>near the expected time"]
  Find --> Heard["passHeardMap<br/>position p heard at h(p)"]
  Heard --> Map["takeMapFromHeard<br/>take frame =<br/>(h(p) + delay + nudge - start) × rate"]
  Rc["recordingClock<br/>take start, frames, end"] --> Map
  Map --> Cut["native looperCut<br/>LoopFiles.cut"]
  Cut --> Layer[("layer_id.wav<br/>L frames")]
  Layer --> Mixer["looperAddLayer<br/>ramps in wherever the cursor is"]
```

- **Delay** = the one calibrated for the current output (`syncDelays`, the same as for playing along). Calibration
  is only done in the Takes view (it needs a song).
- **Capture rate** measured from the take itself (`frames / (endNs − startNs)`): absorbs the ~10 ppm drift between
  the amp's clock and the phone's. Fractional frames: Hermite interpolation.
- **Seam**: the last 5 ms crossfade into what was playing before the wrap (pre-roll), so it does not click. Stop in
  the middle = ramp + silence from `punchNs`.
- **Growing take**: with another layer queued the same take keeps going; the cut reads the file while it grows,
  using `KatanaUsb.recordingClock()` (C `ac_engine_rec_clock`).
- Free loop, 1st layer: nothing was playing on the phone, so position `p` is simply `t0 + p`.
- **Per-layer nudge** (ms): redoes the cut from the stored raw take; "Use on headphones" carries the value to the
  output's delay (`ouvido` mode).

## 5. Mixer (`LayerMixer.kt`)

- N float stereo layers (memory-mapped WAV), each with a gain, summed in a loop `[0, L)` without Sonic.
- Effective gain: mute = 0; when some layer is soloed, only soloed ones play (`effectiveGains`).
- Every gain change (in, out, mute) is a 10 ms ramp; the layer list is swapped as a whole (the renderer never sees a
  half-built list).
- The clock is the same as in song mode: each pass is logged as a jump, so the alignment reuses the `ClockLog`.

## 6. Persistence

```text
gravacoes/
└── loop_YYYYMMDD_HHMMSS/
    ├── session.json        settings, L, layers, redo stack, counters
    ├── layer_<id>.wav      layer: float 32 stereo, exactly L frames
    └── rec_<n>.wav         raw take (stereo, no ramp), kept to redo cuts
```

- Undo moves the last layer to the `redo` stack; a new layer empties redo.
- `filesToDelete` only deletes layers/raw takes that no remaining layer (nor one in redo) uses.
- Recordings in `loop_*` do not show up in the Takes list. `katana-player`'s file functions (`looperReadText`,
  `looperWriteText`, `looperDelete`...) refuse paths outside `gravacoes/loop_*`.
- `session.json` format: see [data.md](data.md#looper-sessionjson).

## 7. Export

`looperExport`: mixes the layers with their effective gains, repeats 1–16 times, normalizes if it goes over 0 dBFS
(reporting how many dB it lowered), 30 ms ramp at the end → 16-bit WAV or M4A → Share / Save to Music.
Name: `katana_loop_YYYY-MM-DD_HH-MM_x<repeats>`.

## 8. Tests

- `src/looper/looper.test.ts`: length and count-in, gains/solo, undo/redo, `session.json`, pass detection on a
  simulated clock with drift and pause, schedule.
- `LooperTest.kt` (JVM): sum, mute, click-free seam, layer entering at the right place, cut with drift and seam,
  Stop, growing file, export.
