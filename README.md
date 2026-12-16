# Katana Editor

Android app that edits the **BOSS Katana-50 Gen 3** amplifier over the USB cable, without BOSS Tone Studio, and
records the sound the amp sends back over the same cable. It also has a backing-track player for playing along, a
layer looper, a tuner and a daily practice routine.

> **Personal, experimental project.** Not affiliated with, sponsored or endorsed by BOSS or Roland Corporation.
> "BOSS", "Katana" and "BOSS Tone Studio" are trademarks of their owners. The protocol was reverse-engineered for
> personal use; use it at your own risk (the app writes to the amp's memory).

## Features

- **Editor**: pedalboard in the order of the amp's chain, on/off and type of each effect in all three colors, every
  parameter of BOOSTER, MOD, FX, DELAY, REVERB, PEDAL FX and AMP; EQ 1/2 (parametric and GE-10), NS, SOLO, CONTOUR,
  SEND/RETURN; channel switching, Save to channel and Revert; follows the physical panel in real time.
- **Presets** on the phone (whole patch), copy of the amp's channels, write a preset to a channel.
- **Global settings** of the amp (LINE OUT, GLOBAL EQ, USB, POWER AMP IN, MIDI) and a full **backup**
  (4 channels + settings) to a file.
- **Recording over USB**: 48 kHz float 32, processed stereo sound + dry guitar, lossless.
- **Play along**: backing track on Bluetooth headphones, recording aligned by a shared clock + latency calibration,
  mix with the song (also with changed speed/pitch), WAV/M4A/MP4 export, camera video aligned to the take.
- **Practice**: A–B loop, speed 50–150 %, pitch ±6, click, automatic BPM, trimming a section of the song, speed
  trainer, a tone per song.
- **Layer looper** that works like a pedal (bars with metronome, or free), with undo/redo and export.
- **Tuner** written in C, running on the dry guitar signal.
- **Daily practice routine** (experimental): a cycle of technique, harmony and vocabulary, with an optional day for
  pentatonics and the Greek modes.
- **Cloud (optional)**: presets synced across devices, takes backed up to S3, Instagram Reels publishing (now or
  scheduled) and bug/idea reports that open GitHub issues.
- Landscape screen in both directions (rotates 180°).

## Status

| | |
|---|---|
| Platform | **Android only** (the amp is a USB class `FF` device; the app uses native Kotlin/C modules). iPhone is not supported. |
| Amp | **only the Katana-50 Gen 3** was tested (firmware 1.07). Other Gen 3 models probably speak the same protocol, but the app only shows the 50's 4 channels. |
| Maturity | experimental, personal use, not in any store. Editing, capture, player, export and tuner were tested on the device; save to channel, presets, backup, video, looper and routine not yet. See [docs/testing.md](docs/testing.md#3-status-on-the-device). |
| Without the amp | the UI runs against a **simulated amp** (also in Expo Go). |

## Build and install

Requirements: Node 24, JDK 21, Android SDK with NDK and CMake, `adb`.

```sh
cd app
npm install
npx expo prebuild -p android         # generates app/android (generated folder, not in git)
cd android
./gradlew assembleRelease
adb install -r app/build/outputs/apk/release/app-release.apk
```

Tests: `npm test`, `npm run typecheck`, `npm run test:native`, `npm run test:tuner` and
`./gradlew :katana-player:testDebugUnitTest` (in `app/android`). Details in [docs/testing.md](docs/testing.md).

Usage: connect the amp to the phone with a USB-C (OTG) cable, accept the USB permission and open the app. For the
backing track use Bluetooth headphones (the USB port is taken by the amp).

## Repository layout

```text
.
├── app/                         Expo / React Native app (TypeScript)
│   ├── App.tsx                  picks USB or the simulated amp
│   ├── src/
│   │   ├── protocol/            Roland SysEx, USB-MIDI, parameter map
│   │   ├── transport/           UsbTransport and MockTransport
│   │   ├── amp/                 amp client, state, patch, save, presets, SYSTEM, backup
│   │   ├── audio/               recording and level meter
│   │   ├── player/              backing track, shared clock, play along, mix, trainer
│   │   ├── video/               camera video and alignment
│   │   ├── looper/              layer looper
│   │   ├── tuner/               notes and tunings
│   │   ├── routine/             practice routine
│   │   ├── cloud/               backend client, login, preset sync, uploads, reports
│   │   ├── prefs/               preferences
│   │   ├── screens/             screens
│   │   ├── ui/                  components (knob, sliders, tuner, transitions)
│   │   └── data/                data generated from BTS (ui.json, system.json, patch_blocks.json, icons)
│   ├── modules/
│   │   ├── katana-usb/          Kotlin + C/JNI + libusb: MIDI, audio capture, take files
│   │   └── katana-player/       Kotlin: decoding, player, Sonic, mix, BPM, video, looper, export
│   ├── native/tuner/            tuner in C (YIN) + tests
│   └── plugins/                 Expo config plugins (USB filter, Share, landscape both ways)
├── backend/                     Go API and worker (Lambda), katana-cli, OpenAPI contract
├── landing/                     the app's landing page (index.html + images)
├── tools/                       Python reverse-engineering tools and generators (below)
├── data/                        data derived from BTS (katana_map.json, katana_ui.json) and pedais.json
├── assets/                      pedal icons (our own drawings), app icon, architecture diagram
├── docs/                        engineering documentation
│   ├── plans/                   BACKEND_PLAN.md, RECORDING_PLAN.md
│   ├── captures/                usbmon captures and amp notifications used for the reverse engineering
│   └── aws/                     IAM policies and S3 lifecycle
├── local/                       not in git: BTS material, test recordings, personal files
└── CLAUDE.md                    the project's technical log (in Portuguese)
```

## Reverse-engineering tools (Python, Linux)

No external dependencies; they talk to the amp through ALSA raw MIDI (`/dev/snd/midiC*D0`, port `KATANA3 MIDI 1`).

| Tool | Purpose |
|---|---|
| `tools/katana.py` | command-line client: `info`, `read ADDR N`, `listen` (editor mode + notifications), `write` (only addresses in the map), `patch N`, `fx ...` |
| `tools/katana_gui.py` | Tkinter test GUI: panel, every effect parameter, chain |
| `tools/katana_probe.py` | Model ID probe using RQ1 (read-only), used to find `01 05 07` |
| `tools/usbmon_sysex.py` | extracts SysEx from a `usbmon` capture (pcap), detects the USB-MIDI packing |
| `tools/gen_map.py` | generates `data/katana_map.json` (every parameter) from BTS's `address_map.js` |
| `tools/gen_ui.py` | generates `data/katana_ui.json` (editing model: controls, labels, pages, chain) from BTS |
| `tools/gen_system.py` | generates `app/src/data/system.json` (global settings) |
| `tools/gen_app_data.py` | copies/generates the app's data in `app/src/data/` |
| `tools/gen_icons.py` | draws the SVG icons of the 67 effect types (`assets/icones/`) |
| `tools/gen_app_icon.py` | generates the app icons |
| `tools/analisa_captura.py` | checks captures/WAVs from the app: rate, gaps, jumps, per-channel levels |

The `gen_*` scripts read the HTML/JS interface embedded in the BOSS Tone Studio installer, extracted locally to
`local/bts_extract/`. That material belongs to BOSS/Roland and **is not in the repository** (`.gitignore`).

## Backend

Optional Go API on AWS for cloud presets, takes, Instagram posts and bug/idea reports. Infrastructure is set up by
hand (step-by-step guide and IAM policies in `docs/`), CI/CD runs on GitHub Actions with OIDC (no keys in the repo)
and the landing page is published on GitHub Pages. Without the backend the app is 100 % local.

![AWS architecture](assets/architecture.drawio.png)

- **Login**: Cognito with passwordless sign-in (email code + passkey), custom domain; the Go code validates the JWT
  (the Lambda Function URL has no auth of its own).
- **API** (`katana-prod-api`): presets in DynamoDB (the cloud is the source of truth, the phone keeps a cache), takes
  uploaded straight from the phone to S3 with pre-signed URLs, posts, reports that open GitHub issues.
- **Worker** (`katana-prod-worker`): publishes Reels through the Instagram Graph API, triggered by the API (publish
  now) or by EventBridge Scheduler (scheduled posts, plus a weekly token refresh and a daily catch-up of stuck posts).
- **Config** in SSM Parameter Store; everything stays in the AWS free tier for personal use.

Editable diagram: [`docs/architecture.drawio`](docs/architecture.drawio). Plan in
[`docs/plans/BACKEND_PLAN.md`](docs/plans/BACKEND_PLAN.md); how to deploy in [docs/backend-deploy.md](docs/backend-deploy.md);
data, statuses and expiration in [docs/backend-data.md](docs/backend-data.md).

## Documentation

- [docs/README.md](docs/README.md): index
- [Architecture](docs/architecture.md) · [Protocol](docs/protocol.md) · [Audio](docs/audio.md) ·
  [Looper](docs/looper.md) · [Data](docs/data.md) · [Files on Android](docs/android-files.md) ·
  [Screens](docs/screens.md) · [Testing and status](docs/testing.md) · [Backend deploy](docs/backend-deploy.md) ·
  [Backend data](docs/backend-data.md)
