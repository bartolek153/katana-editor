# Katana Editor documentation

Engineering documentation for the Android app that edits the BOSS Katana-50 Gen 3 over USB and records the amp's
audio. Diagrams are written in Mermaid (GitHub renders them straight from the Markdown).

| Document | Contents | Diagrams |
|---|---|---|
| [architecture.md](architecture.md) | Constraints, layers, components, deployment, concurrency, decisions | layers, components, deployment |
| [protocol.md](protocol.md) | USB, USB-MIDI, Roland SysEx, address map, sequences | connection, editing, notifications, channel switch, patch write, watchdog |
| [audio.md](audio.md) | Capture, shared clock, player, play along, mix, export, video, tuner, BPM | capture pipeline, player, recording along, export, video, tuner |
| [looper.md](looper.md) | Layer looper: states, schedule, pass alignment, mixer, files | state machine, alignment |
| [data.md](data.md) | JSON and audio formats (presets, songs, prefs, routine, backup, `.sync.json`, `.video.json`, `session.json`) | data model |
| [android-files.md](android-files.md) | Where each file lives on the phone (filesDir, cache, external storage, MediaStore) | tree + flow between folders |
| [screens.md](screens.md) | Navigation, tabs, sheets, Settings | navigation map |
| [backend-deploy.md](backend-deploy.md) | Backend on AWS: step-by-step creation (CLI/console), GitHub Actions, SSM, costs | AWS components |
| [backend-data.md](backend-data.md) | Backend: DynamoDB table, statuses of posts/takes/reports, when each thing expires | post statuses |
| [testing.md](testing.md) | Automated tests, build/install, what has been tested on the device | — |

Other sources in the repository:

- [`architecture.drawio`](architecture.drawio): editable AWS diagram (image in `assets/architecture.drawio.png`).
- [`plans/RECORDING_PLAN.md`](plans/RECORDING_PLAN.md): plan and results of the audio-capture validation.
- [`plans/BACKEND_PLAN.md`](plans/BACKEND_PLAN.md): backend contract and plan.
- [`CLAUDE.md`](../CLAUDE.md): detailed technical log of the project (findings, decisions, open items), in Portuguese.
- The comment at the top of each code file: the closest explanation of what that code does.
