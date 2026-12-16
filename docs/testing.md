# Testing, building and status

## 1. Automated tests (on the PC)

All commands from `app/`.

| Command | What it runs | Requirements |
|---|---|---|
| `npm test` | TypeScript tests with `node:test` via `tsx` (`src/**/*.test.ts`) | Node 24 |
| `npm run typecheck` (= `npx tsc --noEmit`) | type checking | Node 24 |
| `npm run test:native` | the capture core in C (`audio_core.c`) with AddressSanitizer + UBSan | gcc or clang |
| `npm run test:tuner` (= `make -C native/tuner test`) | the C tuner against 90 synthetic notes | gcc, make |
| `cd android && ./gradlew :katana-player:testDebugUnitTest` | katana-player JVM tests | JDK, Android SDK, generated `android/` folder |

Useful variations:

- `KATANA_RAW=capture.raw npm run test:native`: checks that the 4-channel WAV comes out byte for byte equal to a
  real capture.
- `make -C native/tuner tuner_wav` and `native/tuner/build/tuner_wav file.wav [-v] [--fmin 65.4]`: runs the tuner
  over a recording.
- `TEMPO_WAV=file.wav ./gradlew :katana-player:testDebugUnitTest`: `TempoTest` analyzes a real file.

The backend has its own tests: `make -C backend test` (Go, with in-memory fakes; no AWS needed).

### 1.1 What each suite covers

| File | Covers |
|---|---|
| `src/protocol/protocol.test.ts` | checksum, RQ1/DT1, USB-MIDI packing, checked against bytes from the BTS capture |
| `src/amp/client.test.ts` | client + simulated amp (connect, read, write, patch switch); a stuck USB write does not block the queue; `ping` detects a silent amp |
| `src/amp/save.test.ts` | PATCH_WRITE + EXPORT sequence with the simulated amp, timeouts, verification |
| `src/amp/patch.test.ts` | 86 blocks / 2649 bytes, read-change-load a preset, corrupted library |
| `src/amp/presets.test.ts` | tolerant parser, delete and undo, filters |
| `src/amp/backup.test.ts` | backup and restore with the simulated amp |
| `src/amp/system.test.ts`, `eqModel.test.ts` | model of the SYSTEM region and of the EQ |
| `src/audio/meter.test.ts` | level meter |
| `src/player/player.test.ts` | song library, calibration (median, pairing), shared clock (interpolation, speed, pause, loop), song trimming (`trimmedSong`) |
| `src/player/takeSync.test.ts` | `takeMap`, onsets, calibration |
| `src/player/trainer.test.ts` | speed trainer |
| `src/looper/looper.test.ts` | length/count-in, gains, undo, `session.json`, pass detection on a clock with drift/pause, schedule |
| `src/video/videoSync.test.ts` | search window and choice of the video alignment |
| `src/routine/model.test.ts` | day cycle, scales, modes and pentatonics, harmonic field, triads, CAGED regions, parser |
| `src/tuner/notes.test.ts` | notes, tunings, nearest string |
| `src/cloud/*.test.ts` | API client, login session, preset sync with offline queue, take upload, reports |
| `modules/katana-usb/.../cpp/test/test_audio_core.c` | SPSC ring, WAV, repair, clock, recording |
| `native/tuner/test_tuner.c` | tuner: open strings, frets, Drop D/C, A4 430–450, weak fundamental, inharmonicity, hum, silence |
| `DspTest.kt` | resampler, WAV, Sonic (speed without changing pitch and vice versa), time accounting |
| `MusicRenderTest.kt` | mix with Sonic: clicks within 2 ms of their place at 0.8/1.25× and ±3 semitones |
| `TempoTest.kt` | synthetic BPM 76–142 (< 0.05 BPM, phase < 7 ms) |
| `VideoSyncTest.kt` | video alignment by sound (simulated room) |
| `LooperTest.kt` | layer mixer, cutting, loop seam, Stop, growing file, export |

Before calling a change done: `npm test` and `npm run typecheck`; if you touched native code, the matching suite.

## 2. Build and install

The `app/android/` folder is **generated** by Expo (Continuous Native Generation) and is in `.gitignore`.
Native configuration lives in `app.json` and in the *config plugins* (`app/plugins/withKatanaUsb.js`,
`withKatanaPlayer.js`, `withSensorLandscape.js`).

Requirements: Node 24, JDK 21, Android SDK with NDK and CMake (`katana-usb` builds libusb and the C tuner).

```sh
cd app
npm install
npx expo prebuild -p android        # generates/updates app/android (run again if app.json, plugins or icons change)
cd android
./gradlew assembleRelease           # APK at app/android/app/build/outputs/apk/release/app-release.apk
adb install -r app/build/outputs/apk/release/app-release.apk
```

- The release build is signed with the debug key (`signingConfig signingConfigs.debug`): fine for personal use,
  not for a store.
- Development alternative: `npx expo run:android` (development build) and `npx expo start`.
- In **Expo Go** the UI opens with the simulated amp (no native modules: no USB, capture or player).
- The phone has a single USB-C port: with the amp plugged in, use `adb` over Wi-Fi (Developer options → Wireless
  debugging → pair with `adb pair <ip:port> <code>`, then `adb connect <ip:port>`; or `adb tcpip 5555` with the
  cable and then `adb connect <phone-ip>:5555`). The adb Wi-Fi link drops when the screen turns off.
- Data generated from BTS: `python3 tools/gen_app_data.py` (from the root) updates `app/src/data/` if
  `data/katana_ui.json`, `data/pedais.json` or the icons change; `python3 tools/gen_system.py` for `system.json`;
  `python3 tools/gen_app_icon.py` for the app icons (they need `prebuild` + a new build).

## 3. Status on the device

Tested with the Katana-50 Gen 3 and an Android phone (Galaxy A55).

### Tested and working

| Feature | Notes |
|---|---|
| USB connection, reading the panel, notifications | since 06/12 |
| Writing parameters (DT1) and the Pedals / EQ & more tabs | the sound changes, reading back matches |
| Watchdog and reconnection | reconnected on its own after a stale connection |
| Audio capture (isochronous libusb) | 10 min without losses with the editor in use; a 5 min 40 s take with 0 errors |
| Player: import, decode, play on the speaker and on Bluetooth headphones | 83 s of MP3 decoded in 4.2 s |
| Export mix + AAC | 86 s → mix 0.5 s + AAC 2 s |
| Tuner | with the guitar: OK |
| Backend (from the CLI, 10/12) | login (email code, custom domain), presets/takes/posts API, take upload to S3, Instagram Reel published, GitHub issue from a report |

### Not tested on the device yet

| Feature | Risk / what to check |
|---|---|
| **Save to channel** (PATCH_WRITE + EXPORT) | overwrites a stored channel; check the amp's reply and the channel afterwards. Can be turned off with `PATCH_WRITE_ENABLED` |
| Revert (PATCH_SELECT of the current channel) | whether the amp really discards the edits |
| Presets (load, store, write to channel) | — |
| SYSTEM settings (writing) and Backup/restore | restore uses PATCH_WRITE |
| Calibration in pickup mode | "play" mode varied 56–157 ms between runs |
| Mix with speed/pitch (Sonic) | processing time on the phone (estimated 20–50× real time) |
| Fine adjustment "Use on headphones" | changes the saved calibration |
| Camera video | permissions, preview, alignment by sound vs. clock, MP4 assembly, long videos, switching tabs while recording |
| Practice (BPM, trimming, speed trainer, tone per song) | — |
| Landscape both ways (`sensorLandscape`) | rotating 180° with the camera on the other side |
| Looper | pass alignment, seam, cutting performance while the take grows |
| Practice routine (including day D: pentatonics and modes) | — |
| Cloud in the app | login and return to the app (`katana://auth`), preset sync between devices, offline queue, take upload, publish/schedule, report with screenshot |

### Known problems

- **Bulk OUT stall** (the write returns −1 after a while): unknown cause; there are defenses (clearing the
  endpoints, watchdog, reconnection).
- **USB drops**: the amp disappears and comes back in ~0.5 s; related to the cable/connector (flipping the connector
  stopped it in one test). A drop takes MIDI and audio down together; the recording closes a valid WAV with reason
  `device`.
- Recording with the app in the background / screen off would need a *foreground service* (not implemented; the
  screen stays on while recording).
- The phone does not charge with the amp plugged into its only USB-C port.
