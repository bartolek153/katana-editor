# Katana Gen 3 USB / SysEx protocol

Everything here was found by reverse engineering: a `usbmon` capture of BOSS Tone Studio (BTS) talking to the amp,
reading the JavaScript embedded in BTS (`address_map.js`, `patch_controller.js` etc.) and tests on the real amp.
Whatever has **not been tested on the amp** yet is marked.

Reference code: `app/src/protocol/` (`sysex.ts`, `usbMidi.ts`, `katana.ts`, `params.ts`), `app/src/amp/client.ts`,
`app/src/amp/save.ts`, `app/modules/katana-usb/.../KatanaUsbModule.kt` and, on the PC, `tools/katana.py`.

## 1. USB

| Item                  | Value                                                                           |
| --------------------- | ------------------------------------------------------------------------------- |
| VID:PID               | `0582:02F0` ("KATANA3"), standard USB mode (BOSS driver)                        |
| Device class          | `FF` (vendor-specific): **not** USB-MIDI nor USB Audio class compliant          |
| Interface 1           | audio playback, alt 1, iso OUT `0x0D` (not used by the app)                     |
| Interface 2           | audio capture, alt 1, iso IN `0x8E`, 4 channels float32 48 kHz                  |
| Interface 3           | MIDI. Alt 0: bulk OUT `0x03` / bulk IN `0x84`. Alt 1: interrupt `0x03` / `0x85` |

The app uses interface 3 **alt 0**. On Linux `snd-usb-audio` recognizes the amp (port `KATANA3 MIDI 1` in
`amidi -l`), which is why the Python tools work without a driver.

> "Generic" mode (power the amp on while holding [MOD]) changes the PID to `02F1`, turns it into a 2-channel 16-bit
> USB Audio Class 1 device and **drops the MIDI interface**: useless for the editor. Powering on while holding
> [BOOSTER] goes back to BOSS mode.

### 1.1 USB-MIDI packing

Only the descriptor is proprietary; the data on the bulk endpoints are **standard 4-byte USB-MIDI events**, cable 0:

| CIN (low nibble of the 1st byte) | Meaning | MIDI bytes in the event |
|---|---|---|
| `4` | SysEx starts or continues | 3 |
| `5` | SysEx ends with 1 byte | 1 |
| `6` | SysEx ends with 2 bytes | 2 |
| `7` | SysEx ends with 3 bytes | 3 |

Example (identity request `F0 7E 7F 06 01 F7`):

```text
04 F0 7E 7F   07 06 01 F7
```

`packSysEx` packs; `UsbMidiParser.feed` rebuilds complete SysEx messages from transfers split at any point (it keeps
state between calls).

## 2. Roland SysEx

| Field | Bytes |
|---|---|
| Roland manufacturer | `41` |
| Device ID | `10` |
| **Model ID** | **`01 05 07`** (3 bytes) |
| Command | `11` = RQ1 (read request), `12` = DT1 (data / write) |
| Address | 4 bytes of 7 bits |
| Size (RQ1 only) | 4 bytes of 7 bits |

```text
RQ1  F0 41 10 01 05 07 11 [a a a a] [s s s s] cs F7
DT1  F0 41 10 01 05 07 12 [a a a a] [data ...] cs F7
cs = (128 - (sum(address + size_or_data) mod 128)) mod 128
```

Addresses and sizes are 28-bit numbers written as 4 bytes of 7 bits. To add offsets the code converts to linear
(`nibble`) and back (`u32`), like BTS's `converter.js`.

Example checked against the BTS capture (PATCH_WRITE to channel 2):
`F0 41 10 01 05 07 12 7F 00 01 04 00 02 7A F7` (sum `7F+00+01+04+00+02 = 0x86`; `128 - 6 = 0x7A`).

### 2.1 Identity

- Request: `F0 7E 7F 06 01 F7`
- Reply from the 50 Gen 3: `F0 7E 10 06 02 41 07 05 00 00 05 00 00 00 F7`
- Byte 10 = model code (BTS table, `model_info.js`): `05` KATANA-50, `06` 100, `07` 100/212, `08` HEAD, `09` Artist,
  `0A` 50 EX, `0B` Artist HEAD. The About screen shows the reply; the backup stores the model.

### 2.2 Replies and notifications

- A large read arrives as **several DT1 messages with consecutive addresses**; `AmpClient` joins them until the
  requested size is complete.
- With **editor mode** on (`7F 00 00 01 = 01`), the amp sends DT1 by itself whenever something changes on the panel
  (knob, button, channel switch). The amp does **not** echo writes made by the app.
- The MASTER knob sends no notification (it is global, outside the patch).

## 3. Address map (main parts)

The full map (2463 patch parameters, SYSTEM, SETUP, TEMP, COMMAND) is generated from BTS by `tools/gen_map.py` into
`data/katana_map.json`; the app uses `app/src/data/ui.json`, `system.json` and `patch_blocks.json`.

### 3.1 Commands and state

| Address | Size | Name | Use |
|---|---|---|---|
| `00 00 00 00` | 2 | current patch | `00 nn`. The amp notifies here when the channel changes |
| `7F 00 00 00` | 1 | EDITOR_LEVEL | BTS reads it on connect |
| `7F 00 00 01` | 1 | EDITOR_MODE | DT1 `01` turns editor mode on (notifications) |
| `7F 00 01 00` | 2 | PATCH_SELECT | DT1 `00 nn` switches channel |
| `7F 00 01 04` | 2 | PATCH_WRITE | DT1 `00 nn` stores the temporary patch in channel `nn` (**not tested on the amp**) |
| `7F 00 01 06` | – | PATCH_INIT | not used (overwrites a channel) |
| `7F 00 01 0E` | – | PATCH_CLEAR | not used (overwrites a channel) |
| `7F 01 01 01..05` | 1 | CMDID_SW_* | state/LED of the effect buttons (the amp sends it after a channel switch) |
| `7F 01 01 09` | 1 | PREVIEW_MUTE | `01` mutes during the write |
| `7F 01 01 0A` | 2 | EXPORT | `40 nn` finishes writing channel `nn` and unmutes |

Patch numbers: `0` PANEL, `1–4` A: CH1–CH4, `5–8` B: CH1–CH4. **The Katana-50 Gen 3 has only 2 channels per bank**:
the app shows PANEL, A: CH1, A: CH2, B: CH1, B: CH2 (patches 0, 1, 2, 5, 6); 3, 4, 7, 8 stay hidden.

### 3.2 Patch

| Address | Size | Contents |
|---|---|---|
| `20 00 00 00` | 16 | name of the temporary patch (ASCII, padded with spaces) |
| `20 00 02 00` | 1 | CHAIN (0–8, block order) |
| `20 00 04 00` | 5 | active color of BOOSTER, MOD, FX, DELAY, REVERB (`0` green, `1` red, `2` yellow) |
| `20 00 06 00` | 10 | AMP: `00` GAIN, `01` VOLUME, `02` BASS, `03` MIDDLE, `04` TREBLE, `05` PRESENCE, `06` POWER, `07` type, `08` RESONANCE, `09` variation |
| `20 00 08 00` | 6 | on/off: BOOSTER, MOD, FX, DELAY, DELAY 2, REVERB |
| `20 00 0A+2v 00` | 8 | BOOSTER for color `v` (type + parameters) |
| `20 00 10+2v 00` / `20 00 16+2v 00` | – | MOD / FX type for color `v` |
| `20 00 1C..26` | 128 + 97 | MOD/FX details (`FX_DETAIL(1–6)`) |
| `20 00 28+2v 00` | – | DELAY for color `v` (`2E/30/32` = DELAY 2) |
| `20 00 34+2v 00` | – | REVERB for color `v` |
| `20 00 3A..46` | – | SOLO, CONTOUR |
| `20 00 4C..58` | – | EQ 1/2 (parametric or GE-10), NS |
| `20 00 5A 00` | – | SEND/RETURN |
| `20 01 1C 0n` | 1 | stored position of effect knob `n` |
| `20 10 00 00 + n × 00 10 00 00` | – | stored patch `n` (same layout as the temporary one); `21 20 00 00` = PREVIEW |

A **whole patch** = 86 blocks from `20 00 00 00` to `20 01 1E 00`, **2649 bytes** (`patch_blocks.json`). That is what
a preset, the backup and a take's "tone" store.

Values with a display offset: stored value = shown value + `ofs` (e.g. BOOSTER BOTTOM −50..50, `ofs` 50). BTS
encodings: `INTEGER1x7` (1 byte), `2x7` (2 bytes of 7 bits), `4x4` (4 bytes of 4 bits, e.g. DELAY TIME). See
`params.ts`.

### 3.3 Globals and mirrors

| Address | Contents |
|---|---|
| `10 00 xx 00` | SYSTEM (LINE OUT, GLOBAL EQ, USB, POWER AMP IN, MIDI...). Direct DT1, no write command. **Writing not tested on the amp.** |
| `30 00 00 00` | INPUT_MODE |
| `30 00 02 0n` | mirror of the effect knob positions |

## 4. Sequences

### 4.1 Connection

On connect, BTS does: identity → RQ1 `7F 01 02 02` → RQ1 `7F 00 00 00` → DT1 `7F 00 00 01 = 01` → names → current
patch → patch dump → `10 00 ..` → `30 00 ..`. The app does the part it needs:

```mermaid
sequenceDiagram
  autonumber
  participant UI as Screen
  participant K as useKatana
  participant C as AmpClient
  participant N as katana-usb
  participant A as Katana

  UI->>K: app mounts
  K->>C: connect()
  C->>N: open() - permission, interface 3 alt 0
  C->>A: Identity Request F0 7E 7F 06 01 F7
  A-->>C: Identity Reply ... 41 07 05 ... F7
  C->>A: DT1 7F 00 00 01 = 01 - editor mode
  loop 5 visible channels
    C->>A: RQ1 name of patch n, 16 bytes
    A-->>C: DT1 name
  end
  K->>C: loadPanel()
  C->>A: RQ1 00 00 00 00, name, CHAIN, colors, switches, AMP, types per color, PEDAL FX
  A-->>C: DT1 replies
  K-->>UI: status ready, panel
```

### 4.2 Editing a parameter

```mermaid
sequenceDiagram
  participant UI as Knob
  participant K as useKatana
  participant C as AmpClient
  participant A as Katana

  UI->>K: writeControl - new value
  Note over K: at most 1 write every 40 ms per address, the last one always goes out
  K->>K: marks edited - blue dot on the channel
  K->>C: write(address, bytes)
  Note over C: single queue, waits bytes/3125 s + 20 ms since the previous send
  C->>A: DT1 address data cs
  Note over A: does not echo its own write
```

### 4.3 Panel notifications

```mermaid
sequenceDiagram
  participant A as Katana
  participant C as AmpClient
  participant K as useKatana
  participant UI as Screen

  A->>C: spontaneous DT1, e.g. 20 00 06 00 = GAIN
  C->>K: onNotify(address, data)
  alt address 00 00 00 00 - channel switch
    K->>K: clears edited
  end
  Note over K: groups bursts, re-reads 150 ms after the last one
  K->>C: loadPanel()
  C->>A: RQ1 ...
  A-->>C: DT1 ...
  K-->>UI: panel updated
```

### 4.4 Switching channel and Revert

BTS has no "discard edits" command: clicking the current patch sends PATCH_SELECT again. The app's **Revert** button
does the same (**to be confirmed on the amp** that this discards the edits).

```mermaid
sequenceDiagram
  participant UI as Channel menu
  participant K as useKatana
  participant A as Katana

  UI->>K: selectPatch(nn)
  K->>K: drops pending knob writes
  K->>A: DT1 7F 00 01 00 = 00 nn
  A-->>K: DT1 00 00 00 00 = 00 nn
  A-->>K: DT1 7F 01 01 01..05 - effect LEDs
  K->>A: RQ1 of the panel
  A-->>K: DT1 ...
```

### 4.5 Saving to a channel (PATCH_WRITE + EXPORT)

Same sequence as BTS's WRITE (`patch_controller.js`), implemented in `src/amp/save.ts`. **Not tested on the amp
yet.** Reply timeout: 15 s (the same as BTS).

```mermaid
sequenceDiagram
  autonumber
  participant UI as Save
  participant S as savePatch
  participant A as Katana

  UI->>S: savePatch(nn, name)
  S->>A: DT1 20 00 00 00 = name, 16 ASCII
  S->>A: DT1 7F 00 01 04 = 00 nn - PATCH_WRITE
  A-->>S: DT1 7F 00 01 04 - confirmation
  alt no reply within 15 s
    S->>A: RQ1 name and AMP of channel nn - checks whether it was written
    S-->>UI: error, saying whether the channel looks written
  end
  S->>A: DT1 7F 01 01 09 = 01 - PREVIEW_MUTE
  S->>A: DT1 7F 01 01 0A = 40 nn - EXPORT
  A-->>S: DT1 7F 01 01 0A - confirmation
  alt no reply
    S->>A: DT1 7F 01 01 09 = 00 - unmute, BTS does not do this
    S-->>UI: error
  end
  S->>A: RQ1 name + AMP of the channel and of the temporary patch - verification
  S->>A: DT1 7F 00 01 00 = 00 nn - PATCH_SELECT
  Note over S,A: 500 ms later re-reads names and panel, like BTS
```

The app only writes to channels 1, 2, 5 and 6 (`WRITABLE_PATCHES`); BTS also lets you write to PANEL.
`PATCH_WRITE_ENABLED = false` turns all of this off.

### 4.6 Loading a preset (current sound, without saving)

`writeTemp` sends one DT1 per block (86) to the temporary patch `20 00 ..`. Stored channels do not change; the channel
is marked as edited. Used by Presets, "Use this tone" (takes, looper layers) and the song's tone.

### 4.7 Watchdog and reconnection

Problem seen on the device: after a while the bulk OUT started returning −1 and only unplugging the cable fixed it;
later, USB drops tied to the cable/connector were also seen. Defenses:

```mermaid
flowchart TD
  T["Every 2.5 s<br/>or when back from the background"] --> Q{"Amp quiet for more than 5 s<br/>or back from background?"}
  Q -- "no" --> T
  Q -- "yes" --> B{"Recording or loading<br/>a whole patch?"}
  B -- "yes" --> T
  B -- "no" --> P["ping = RQ1 00 00 00 00"]
  P --> R{"Replied within 2 tries?"}
  R -- "yes" --> C{"Channel changed?"}
  C -- "yes" --> L["re-reads the panel"] --> T
  C -- "no" --> T
  R -- "no" --> X["RECONNECTING<br/>close and connect again"]
  X --> Z{"Connected?"}
  Z -- "yes" --> T
  Z -- "no" --> Y{"Tried 3 times already?<br/>waits 0.8 s, 1.6 s, 2.4 s"}
  Y -- "no" --> X
  Y -- "yes" --> E["error screen<br/>Try again / Use simulated amp"]
```

In native code each bulk write has a 1 s timeout; if it fails: `CLEAR_FEATURE(ENDPOINT_HALT)` on both endpoints +
`setInterface` alt 1 → alt 0 and one retry. The returned error carries diagnostics (time until the failure, last data
received, whether the reader thread is alive). In JS each write also has a timeout (1.5 s) so the queue never
stalls. Cause of the original stall: **unknown** (BTS sends no keep-alive).
