# Plan: recording module (Record tab)

Goal: record the sound that comes out of the Katana over USB while playing along with a backing track, with the
option of filming with the phone's camera. Personal use (the app is not going to the Play Store).

## Decisions
- **The backing track plays on Bluetooth headphones** (or the phone's speaker); **the guitar comes out of the amp's
  speaker**. You cannot hear the guitar through Bluetooth headphones (~150–300 ms of delay).
- The amp's USB audio only needs to **capture** (nothing is played through the amp).
- The recording is offset from the song by the headphone delay; the app compensates:
  - delay reported by Android (`AudioTrack.getTimestamp`, which usually includes Bluetooth's);
  - optional calibration: play along with a click and measure the delay (median).
- User's phone: Galaxy A55, **a single USB-C port** (taken by the amp). Consequences:
  - `adb` has to go over Wi-Fi during tests (`adb tcpip 5555` with the cable, then `adb connect IP:5555`);
  - the phone does not charge while the amp is plugged in (long sessions drain the battery).

## What the Katana's USB audio is (already known, see CLAUDE.md)
- Interfaces 1 (playback, iso OUT `0x0D`) and 2 (capture, iso IN `0x8E`), alt 1, **class FF**: Android does not offer
  it as a sound card. The Java/Kotlin USB API cannot do isochronous transfers → needs **NDK + libusb** using
  `UsbManager`'s fd (`libusb_wrap_sys_device`).
- Capture: 4 channels, float32, 48 kHz. Channels 1/2 = processed stereo sound; 3/4 = dry guitar (duplicated mono,
  ~18 dB lower).
- MIDI (interface 3) and audio (interfaces 1/2) share the same USB connection → the same native module (or the same
  fd) handles both.

## Results (07/12)
- **Stage 0**: Android does NOT offer the amp as audio (only the internal microphone among the inputs). The A55's
  kernel has `snd-usb-audio` and it binds to interfaces 1/2 (and to 3 until the app claims it); when the app claims 3,
  the ALSA card disappears, but the driver stays bound to 1/2.
- **Stage 1**: interfaces 1/2 claimed with `claimInterface(force=true)` (detaches snd-usb-audio). Iso endpoints
  `0x0D`/`0x8E`, 132 bytes, interval 1 (every microframe, 8000/s).
- **Stage 2: PASSED.** libusb 1.0.30 (`modules/katana-usb/android/src/main/cpp/`) with Kotlin's fd
  (`libusb_wrap_sys_device`, no discovery). Pitfall: do NOT use libusb's auto-detach (its DISCONNECT_CLAIM excludes the
  "usbfs" driver → EBUSY if Kotlin already claimed it). 10 s: 480,002 frames (48,024 Hz), 80,000 packets of 96–112
  bytes (6–7 frames), 0 errors, float32 × 4 channels confirmed, 1≠2 (stereo), 3=4 (dry, ~9 dB lower at peak), no gaps
  or jumps (`tools/analisa_captura.py`). MIDI working at the same time. Files in `local/audio_teste/android/`.
  Provisional Studio tab: `src/screens/StudioTestTab.tsx`.
- `adb` over Wi-Fi drops when the screen turns off (Wi-Fi power saving): keep the screen on or use the cable to `pull`.
- **Stage 3: PASSED (capture).** 10 min with the editor in use: 28,800,137 frames in 599.997 s (48,000.5 Hz), 4,800,000
  packets, 0 errors, no gaps or jumps. No MIDI failure during the recording. **The user listened to the WAVs: very
  good audio.** Battery/CPU not measured (item 1 shows CPU and battery in the Studio tab). One MIDI failure at 08:24
  (before the recording) happened with the phone just moved from the PC cable back to the amp: write −1 in 0 ms,
  every unstick attempt −1 (dead fd), last data 7 min earlier → a stale connection to an amp that had been unplugged
  (the DETACHED event probably did not arrive with the app in the background); the watchdog reconnected on its own.
  It does not look like the old stall (that one did not recover by reopening).

## Building, item 1: real capture (07/12, tested on the phone: OK)
Branch `feature/gravacao`. Needs a new APK (`npx expo run:android` or EAS); no new dependencies.
- **C** (`modules/katana-usb/android/src/main/cpp/`): `audio_core.c/h` = core without libusb/JNI (lock-free 4 MiB SPSC
  ring ≈ 5.4 s, meter, WAV, repair), tested on the PC: `npm run test:native` (gcc/clang with ASan/UBSan; also passed
  TSan; `KATANA_RAW=capture.raw` checks that the 4-channel WAV comes out byte for byte equal to a real capture).
  `katana_audio.c` = JNI + libusb: USB thread (8 × 32 packets in flight, as in stage 2; priority −16 if the system
  allows) only copies frames into the ring; the writer thread measures the level and writes. No allocation or IO in
  the callback.
- **Continuous capture** while the Studio tab is open; recording only turns writing on/off → no gaps. It starts on the
  next block after the tap; on stop it writes what already arrived + the ramp. 3 ms ramp in and out (against clicks;
  `fadeMs: 0` turns it off). Leaving the tab while recording: the recording continues.
- **Format: float 32-bit WAV, 48 kHz** (exactly the amp's samples: no conversion, no clipping, no dither; 24-bit is
  left for export). Layouts: `stereo` (1/2), **`stereo+dry` (default)** = stereo + a mono `<name>_seco.wav` (channel 3;
  4 is a copy) for re-amping/editing, `quad` = the 4 raw channels (diagnostics). ≈ 23 MB/min stereo, 35 MB/min with
  dry, 46 MB/min 4 channels. WAV limit (4 GB): ~3 h stereo → stops by itself with reason `limit`.
- **Recoverable**: header rewritten every 1 s recorded (direct writes to the fd, no stdio buffer: whatever was written
  survives the app dying); `listRecordings` repairs WAVs with a stale header (cuts the incomplete frame). Amp unplugged
  / write error → closes a valid WAV (reason `device`/`io`).
- **Kotlin** `AudioCapture.kt`: forcibly claims interface 2 and calls the C code; files in
  `Android/data/com.katanaeditor.app/files/gravacoes/take_YYYYMMDD_HHMMSS[_seco].wav`; screen kept on while recording
  (FLAG_KEEP_SCREEN_ON, no new dependency); MIDI's `closeInternal` stops the capture before closing the fd. Events:
  `onAudioLevel` (50 ms: peak/RMS dBFS per channel, time, packets/errors/lost, queue; every 1 s the CPU of the process
  and of the 2 audio threads, measured rate, battery % and mA) and `onAudioStatus`.
- **JS**: API in `modules/katana-usb/index.ts`; `src/audio/meter.ts` (tested) and `useRecorder.ts`;
  `StudioTestTab.tsx` = Record/Stop, format, 4-channel meter, counters, CPU/battery, list of WAVs.
- `tools/analisa_captura.py` now also reads the app's WAVs (1/2/4 channels) and warns about a stale header.

### Test of a parallel version (07/12 12:45–13:03; code in `git stash` "captura de verdade (versão master…)")
Without knowing about this branch, the capture was redone on master with the same architecture (USB thread → 4 MiB
queue → writer thread, processed float 32 WAV + `_seco`) and tested on the amp; it was later dropped in favor of this
one. What holds for any version:
- **The engine copes:** 6 min 14 s with 1 errored packet in 3 million, 0 queue overflows, exactly 48 kHz (8000
  packets/s = 48,000 frames/s), no gaps or jumps (`local/audio_teste/android/tomadas/`).
- **USB drops = cable/connector:** with the USB-C cable one way round the amp dropped 4 times in 4 min
  (`usbDeviceRemoved` + back in 0.5 s with a new address, no event on the phone's port; status 5 = NO_DEVICE).
  **Flipping the connector**, 6 min without a single drop. A drop takes MIDI (bulkTransfer −1, dead fd) and audio down
  together; the lost packets are only the ~10 ms of that instant.
- `adb` over Wi-Fi: the phone switches between several saved home networks and changes IP (e.g. `.125` → `.171`);
  redo `adb connect` with the new IP.

### Test of this version on the phone (07/12 13:27, APK with all branches merged)
- Works: an intact 87.3 s take (`local/audio_teste/android/gravacoes/`), valid WAV, no gaps/jumps, `lostFrames=0`;
  it ended with `reason=device` because of a **USB drop** (72 errored packets = only that instant).
- The drops came back (13:28:49 and 13:29:26, same signature: gone and back in 0.5 s). Android logs no cause (no
  access to the kernel log without root); ruled out: thermal control (SIOP limits brightness every 10 s, a
  coincidence), network switch, app activity. Cause still open: cable/connector, the amp's USB reset or interference.
  Next step: same cable on the Linux PC with `dmesg -w` during a long capture.
- **13:31: item 1 PASSED.** A 5 min 40 s take (340.3 s) stopped by the user: `reason=user`, `lostFrames=0`,
  `pktErrors=0`, no gaps/jumps, peaks −6 dBFS (processed) / −18 dBFS (dry). No USB drop.

### Phone test (item 1)
1. Install the new APK; `adb` over Wi-Fi (`adb tcpip 5555` with the cable, then `adb connect IP:5555`).
2. Plug in the amp, open the Studio tab: "Captura ligada · ~48000 Hz", the meter moves when playing (3/4 = dry).
3. Record 10 s (Stereo + dry), stop; record again; switch channel/turn knobs while recording; go to Pedals while
   recording and come back. Check "Captura sem perdas" (lossless capture) and CPU/battery.
4. Error tests: pull the cable while recording (the WAV must stay valid, reason "amp disconnected").
5. Pull and analyze:
   `adb pull /sdcard/Android/data/com.katanaeditor.app/files/gravacoes/ local/audio_teste/android/`
   `python3 tools/analisa_captura.py local/audio_teste/android/gravacoes/take_XXXX.wav` (and the `_seco.wav`).
6. Long run: 30 min with "Stereo + dry" to measure battery/CPU (note the % at the start and at the end).

## Validation before building (in order; each stage removes one risk)

### Stage 0: what Android sees (no code, ~5 min)
Amp plugged into the phone, `adb` over Wi-Fi.
```
adb shell cat /proc/asound/cards      # did the kernel create a sound card for KATANA3?
adb shell dumpsys usb                 # interfaces/endpoints Android sees
adb shell dumpsys audio | grep -i usb # does Android offer the amp as an audio device?
```
- If Android offers the amp as USB audio (unlikely): record through the normal API (`AudioRecord`), no NDK.
- Otherwise: go on to stage 1.

### Stage 1: claiming the audio interfaces (Kotlin, 1 build)
Diagnostic function in the `katana-usb` module: list interfaces 1/2 with every alt setting, endpoints (address, type,
`maxPacketSize`, interval) and try `claimInterface` (force) on 1 and 2.
- **Passes if:** both interfaces can be claimed, and the `0x0D`/`0x8E` (iso) endpoints show up on alt 1.

### Stage 2: capture proof of concept (C + libusb, the decisive stage)
Test function `recordTest(seconds)`: libusb with the app's fd, interface 2 alt 1, isochronous transfers on `0x8E`
(several in flight), writes the raw bytes to a file in the app. No UI. Pull with `adb pull` and analyze on the
computer (Python script):
- **Rate:** 10 s → ~480,000 frames (4 channels × float32). Missing = lost packets.
- **Gaps:** play a long note; look for holes/discontinuities.
- **Comparison:** the same thing recorded on Linux (`arecord -D hw:N,0 -f FLOAT_LE -c 4 -r 48000`): channels 1/2
  processed, 3/4 dry, same levels.
- **Passes if:** correct rate, no audible or detectable gap, signal equal to Linux's.

### Stage 3: stability (10 min)
Record 10 minutes with the editor in use (turning knobs, switching channel during the recording).
- MIDI and audio together must not stall each other.
- See whether the MIDI stall seen before (bulk OUT returns −1 after a while) relates to time in use / to audio.
- Measure battery and CPU use.
- **Passes if:** 10 min without lost samples and with the editor responsive the whole time.

## After validation (building)
1. ~~Real native capture module~~ (done and tested on the phone 07/12, see above).
   Pending: recording with the app in the background/screen off would need a foreground service.
2. Play the backing track (Bluetooth headphones) and record along, with delay compensation + calibration.
   **07/12: player (`katana-player`, Studio → Music) tested on the phone:** imported an MP3 from the Download folder
   (83.4 s decoded to 48 kHz in 4.2 s, 0 clipped samples), played on the speaker (AudioTrack reports 240 ms) and on
   **Bluetooth headphones OK** (the A2DP HAL reports 150 ms of delay). Missing: recording along and compensating.
   **07/12 (afternoon): play along implemented** (commits 7a5a0d1, ad80acc): the capture stamps the time of each frame
   (the take's startNs/endNs), `takeSync.ts` (take → song map, onsets, calibration), `usePlayAlong` (Record starts the
   song, `.sync.json` written by native code, Mix button → `_mix.wav`), calibration "headphones on the pickup" (devices
   only) and "playing". Test 1: calibration by playing varied 56–157 ms between runs (human reaction) → the pickup mode
   was created (**not tested yet**). The `.sync.json` failed in the 1st test (expo-file-system permission; fixed, still
   to test). Take `local/audio_teste/android/tocar_junto/take_20261207_142148*` + mixes made on the PC with the song
   entering at 250–650 ms (user: 250 ms "almost perfect, but late"; still to say which one sounds in time).
   Next: test the pickup calibration, record a take, Mix in the app and compare.
3. Import a backing track (see "Backing track from YouTube" below); decode and convert to 48 kHz with
   `MediaExtractor` + `MediaCodec`.
4. Camera: **done on 08/12 (branch `feature/camera`, still to test on the phone; see CLAUDE.md → Studio → Video)** with
   expo-camera (CameraX) recording video + microphone; alignment by the shared clock (progress events × `startNs`)
   refined by correlating the microphone's onsets with the take; final MP4 with MediaExtractor + MediaMuxer (video
   copied, not re-encoded; take/mix audio as AAC); Media3 Transformer was not needed. Keep the screen on.
5. Record tab (prototype already approved): count-in, waveform, meter, takes, delete with Undo, **"Use this tone"**
   (stores the reading of the temporary patch with the take; read-only), export WAV/MP3/video.

## Backing track from YouTube (to be decided)
Downloading from YouTube goes against YouTube's terms of service, even for personal use; the decision is the user's.
Options:
- **A. Existing app + "Share"** (least work): download with an app that uses yt-dlp (e.g. Seal, NewPipe) and share
  the file with Katana Editor. Our app only needs to import files.
- **B. yt-dlp inside the app** (`youtubedl-android`, embeds Python + yt-dlp): paste the link and download. Much bigger
  APK, and yt-dlp needs frequent updates (it breaks when YouTube changes).
- **C. The computer downloads, the phone receives:** yt-dlp on the PC and send it with `adb push` or a shared folder.

## Open risks
- Isochronous via libusb on the A55's kernel (stage 2 answers it).
- MIDI stall after some time in use (still no cause; stage 3 helps).
- Battery: the phone does not charge with the amp plugged in.
