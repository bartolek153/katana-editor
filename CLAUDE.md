# Projeto: editor mobile para BOSS Katana Gen 3 (engenharia reversa do protocolo)

Objetivo: criar um app de celular que edita os efeitos/parâmetros de um BOSS Katana Gen 3,
substituindo o BOSS Tone Studio (BTS) oficial. Usuário fala português.

## Hardware e ambiente
- Amp: BOSS Katana Gen 3, USB `0582:02f0` ("KATANA3"), firmware reportado `05 00 00 00`.
- A VM `windows10` tem filtro USB para o KATANA3: quando ela está ligada, pode capturar o amp de novo
  (some do `amidi -l`). Liberar pelo menu USB da VM.
- Usuário tem Linux e Windows. Não tem o adaptador BT-DUAL (caro).
- Linux: o kernel reconhece o amp sem driver (snd-usb-audio tem suporte ao formato Roland).
  Porta aparece em `amidi -l` como `KATANA3 MIDI 1`. O número da placa muda entre boots:
  `hw:N,0,0` = `/dev/snd/midiCND0` (já foi N=2, depois N=0).
- Windows: precisa do driver da BOSS. BTS: `C:\Program Files (x86)\BOSS\BOSS TONE STUDIO for KATANA Gen 3\` (32 bits, usa WINMM).

## Descobertas
### USB
- Classe do dispositivo `FF` (vendor-specific), NÃO é USB-MIDI class compliant.
- Interface 3 = MIDI (formato Roland): bulk OUT `0x03`, bulk IN `0x84` (alt 0);
  alt 1 usa interrupt `0x03` / `0x85`.
- **Empacotamento confirmado (usbmon)**: eventos USB-MIDI padrão de 4 bytes, cabo 0, nos endpoints
  bulk 0x03/0x84 (CIN 4 = SysEx continua, 5/6/7 = termina com 1/2/3 bytes). Ex.: identity request
  = `04 F0 7E 7F 07 06 01 F7`. Só o descritor é vendor-specific; os dados são USB-MIDI comuns.
- Implicação: o MIDI nativo do Android provavelmente não reconhece o amp (classe FF), mas
  WebUSB / Android USB Host só precisa empacotar em USB-MIDI e mandar no bulk 0x03.

### MIDI / SysEx (CONFIRMADO por captura usbmon do BTS, `docs/capturas/cap.pcap` / `docs/capturas/cap_sysex.txt`)
- Identity Request `F0 7E 7F 06 01 F7` → resposta `F0 7E 10 06 02 41 07 05 00 00 05 00 00 00 F7`.
- **Model ID = `01 05 07`** (3 bytes). Endereço 4 bytes, tamanho 4 bytes:
  RQ1 `F0 41 10 01 05 07 11 [a a a a] [s s s s] cs F7`, DT1 `F0 41 10 01 05 07 12 [a a a a] [dados] cs F7`.
  Checksum Roland: `(128 - sum(endereço+dados) % 128) % 128`.
- Sequência do BTS ao conectar: identity → RQ1 `7F 01 02 02` (1 byte, veio 00) → RQ1 `7F 00 00 00`
  (veio 01) → **DT1 `7F 00 00 01` = `01` (ativa modo editor)** → leitura dos nomes → RQ1
  `00 00 00 00` (2 bytes, patch atual) → dump do patch atual (`20 00 ..`) → região `10 00 ..` → `30 00 ..`.
  BTS não mandou nada ao fechar (ou o usuário fechou depois de parar a captura).
- Com modo editor ativo, o amp notifica sozinho (DT1 IN) mudanças no painel e troca de patch.

### Mapa de endereços (parcial)
- `00 00 00 00` (2 bytes): número do patch atual (`00 01`, `00 02`, `00 05`...). Amp também
  notifica aqui ao trocar.
- `7F 00 01 00` (2 bytes): **trocar de patch** (DT1 do BTS: `00 02`, `00 05`). Amp ecoa e
  depois manda `7F 01 01 01..05` (variação de cada seção de efeito, ver abaixo).
- Nomes dos patches (16 ASCII): `20 10 00 00` + n×`00 10 00 00` (endereço 7 bits), n=0..8
  (0 = PANEL?, 1–4 = A1–A4?, 5–8 = B1–B4?; confirmado: patch 2 = `20 30` "Base", patch 5 = `20 60`
  "KATANA"). `21 20 00 00` = "PREVIEW".
- Patch atual (temporário) em `20 00 xx 00`, lido em blocos pares (`20 00 00 00` nome 16 bytes,
  `20 00 02 00` 3 bytes, `04` 5, `06` 10, `08` 6, `0A/0C/0E` 8, `10..1A` 1, `1C` 128, `1D` 97,
  `1E` 128, `1F` 97, ... até `20 01 1E 00`).
- Seção AMP `20 00 06 00` (10 bytes): `00` GAIN, `01` VOLUME, `02` BASS, `03` MIDDLE, `04` TREBLE,
  `07` **tipo de amp** (valores vistos 03–05), `09` **variação do amp** (0/1). `05,06,08` = PRESENCE, POWER, RESONANCE (nomes em `katana.ts`).
  (confirmado girando o painel com `tools/katana.py listen`, `docs/capturas/listen1.txt` / `docs/capturas/listen2.txt`)
- MASTER não gera notificação nenhuma (provavelmente global e fora do patch).
- **Liga/desliga dos efeitos: `20 00 08 xx`** = BOOSTER `00`, MOD `01`, FX `02`, DELAY `03`, DELAY2 `04`
  (delay do solo), REVERB `05` (pelo mapa do BTS; antes eu achava que REVERB era `04`). Testado com
  `tools/katana.py fx booster` (LED acende, som muda).
- Seções de efeito: botão = `20 00 04 0n` (n: 0 BOOSTER, 1 MOD, 2 FX, 3 DELAY, 4 REVERB; valor 0–2 =
  variação/cor), espelhado em `7F 01 01 0(n+1)` (LEDs). Knob = `20 01 1C 0n` (posição gravada no
  patch), espelhado em `30 00 02 0n`, e mexe em parâmetros reais do efeito da variação ativa (v):
  - BOOSTER: bloco `20 00 0A+2v 00` (8 bytes; knob mexeu `01` e `06`)
  - MOD: bloco `20 00 1C+2v 00` (128 bytes) + `20 00 1D+2v 00` (97 bytes) (knob: `1D 37`/`1D 3B` com
    v=0, `1F 45` com v=1 — depende do tipo de efeito)
  - FX: `20 00 22+2v` / `23+2v` (knob: `23 19` com v=0, `27 5A` com v=2)
  - DELAY: `20 00 28+2v 00` (knob: `05` e `07`)
  - REVERB: `20 00 34+2v 00` (knob: `0A`)
  O knob de efeito é uma "macro": um giro mexe 1–2 parâmetros do efeito.
- Cores das variações: 0 verde, 1 vermelho, 2 amarelo (confirmado pelo usuário).
- Tipo de efeito em cada cor v (0 verde, 1 vermelho, 2 amarelo), pelo mapa do BTS:
  BOOSTER `20 00 0A+2v 00` (23 tipos), MOD `20 00 10+2v 00` e FX `20 00 16+2v 00` (mesma lista de
  31 tipos; MOD = FX(1–3), FX = FX(4–6)), DELAY `20 00 28+2v 00` (8), REVERB `20 00 34+2v 00` (5).
  Parâmetros detalhados de MOD/FX em `FX_DETAIL(1–6)` = `20 00 1C..26`. Escrita testada: booster
  vermelho → T-SCREAM (releitura ok).

- DELAY 2 (segundo delay): `20 00 08 04` liga; tipo/parâmetros em `DELAY(4..6)` = `20 00 2E/30/32`.
  Suposição: usa a cor do DELAY (`20 00 04 03`), não há COLOR próprio — a confirmar.
- CHAIN: `20 00 02 00` (0–8). Ordem dos blocos em cada valor: `data/katana_ui.json` → `chain_orders`.

### Mapa oficial do BTS (fonte principal daqui pra frente)
- O `.exe` do BTS tem um ZIP embutido com a interface HTML/JS: `unzip` extrai para `local/bts_extract/`
  (cópia da pasta do BTS em `local/bts_files/`). `html/js/config/address_map.js` = TODOS os parâmetros
  (nome, endereço, tamanho, min/max/ofs); `resource.js` = listas de nomes (tipos de efeito etc.).
- Endereços no JS já estão no formato de bytes de 7 bits; `converter.js` `nibble()` converte para linear.
- `tools/gen_map.py` gera `data/katana_map.json` (2463 parâmetros do patch temporário `20 00..`, SYSTEM
  `10 00..`, SETUP, TEMP `30 00..`, COMMAND `7F 00..`, + enums). Patches gravados 1–10 têm o mesmo
  layout em `20 10..`, `20 20..` … `21 20..`.
- Comandos (`7F 00 ..`): `00 00` EDITOR_LEVEL, `00 01` EDITOR_MODE, `00 02` RUNNING_MODE,
  `01 00` PATCH_SELECT (2 bytes), **`01 04` PATCH_WRITE (salvar patch, 2 bytes — não testado no amp)**,
  `01 06` PATCH_INIT, `01 0E` PATCH_CLEAR, `7F 01 01 01..09` CMDID_SW_* (estado dos botões/tap),
  `7F 01 01 09` PREVIEW_MUTE, `7F 01 01 0A` EXPORT (2 bytes).
- **WRITE do BTS** (lido no JS, 07/12; `businesslogic/bts/patch_controller.js:131-142, 324-391`,
  `util.js:72`, `midi_observe_controller.js:41-47`): (1) DT1 `20 00 00 00` = nome (16 ASCII, espaços);
  (2) DT1 `7F 00 01 04` = `00 nn` (nn = nº do patch: 0 PANEL, 1–4 A, 5–8 B) e **espera o amp responder com
  DT1 em `7F 00 01 04`** (prazo 15 s; sem resposta = erro); (3) DT1 `7F 01 01 09` = `01` (mute);
  (4) DT1 `7F 01 01 0A` = `40 nn` (EXPORT, 0x40 = desmutar) e espera DT1 em `7F 01 01 0A`; (5) PATCH_SELECT
  `00 nn`; 500 ms após a resposta do (2) relê os nomes e o temporário. Ex. canal 2:
  `F0 41 10 01 05 07 12 7F 00 01 04 00 02 7A F7`, `… 7F 01 01 09 01 75 F7`, `… 7F 01 01 0A 40 02 33 F7`.
  O BTS deixa gravar no PANEL (aparece no diálogo); o app não (só 1, 2, 5, 6). O librarian grava presets
  escrevendo DT1 direto na memória do canal + EXPORT (não usado no app).
- **Descartar edições**: o BTS não tem comando (só `PATCH_TEMP_CLEAR 7F 01 00 03` comentado em
  `address_const.js:29`); clicar no patch atual manda PATCH_SELECT de novo. O app faz o mesmo (Reverter).
- Valores com `display_offset`: valor guardado = valor mostrado + ofs (ex. BOOSTER_BOTTOM −50..50, ofs 50).
- **SYSTEM `10 00 xx 00`** (configurações globais, fora do patch; mapa do BTS, `tools/gen_system.py` → `app/src/data/system.json`):
  `00` STEREO EXPAND (o BTS não mostra), `02` USB (`00` TO EFFECT LEVEL −20..20 dB ofs 20, `01` EFFECT OUT, `02` MIX,
  `04` DRY OUT 0–100 = 0–200%, `03` LOOP BACK), `04` GLOBAL EQ (`00` SW, `01` memória 0–2 verde/vermelho/amarelo),
  memória n=1–3: `06/08/0A` POSITION (INPUT/OUTPUT/LINE OUT/SP OUT) + TYPE (PEQ/GE-10), PEQ `0C/0E/10` (11), GE-10
  `12/14/16` (11, ±24 = ±12 dB), `18` LINE OUT (`00` CUSTOM M1/M2, `01` AIR FEEL 0 REC/1 LIVE/2 BLEND, `02` SW 0 AIR FEEL/1
  CUSTOM), `1A/1C` CUSTOM M1/M2 (MIC TYPE, DISTANCE 0–20 cm, POSITION 0–10 cm, AMBIENCE PRE/LEVEL), `1E` POWER AMP IN
  (HPF TYPE, FREQ 1–100 Hz ofs −1, LEVEL), `20` POWER CONTROL (só Artist), `22` GA-FC (não no 50 Gen 3), `24` MIDI RX CH,
  `26` RX CC (19; lista CC#1–31, 64–95), `28` RX PC (9; PANEL + A/B CH1–4). DT1 direto, sem comando de gravar (o BTS também
  não tem). `00 00 00 00` = SETUP (só o número do patch). **Nada disso foi testado no amp ainda.**
- Identity: byte 10 da resposta = código do modelo (BTS, `model_info.js`): `05` KATANA-50 (50 Gen 3: sem GA-FC, sem POWER
  CONTROL, 2 canais por banco), `06` 100, `07` 100/212, `08` HEAD, `09` Artist, `0A` 50 EX, `0B` Artist HEAD.
- `30 00 02 0n`: espelho das posições dos knobs de efeito. `30 00 00 00` INPUT_MODE (2/3 = POWER AMP IN em uso, pelo BTS).

### Áudio USB (06/12, `lsusb -v` + `arecord`)
- Interfaces 1 (playback, iso OUT `0x0D`) e 2 (captura, iso IN `0x8E`), alt 1, **classe FF** (não é USB Audio
  class) → Android não vê como placa de som; precisa de driver próprio (libusb/NDK, isócrono). No Linux o
  snd-usb-audio reconhece: `arecord -D hw:N,0 -f FLOAT_LE -c 4 -r 48000`.
- Formato: **4 canais, 48 kHz, float 32**, implicit feedback (sync = o endpoint oposto).
- Captura: **canais 1/2 = som processado estéreo** (com efeitos; caudas de delay/reverb aparecem com a
  guitarra muda; 1≠2 com efeito estéreo), **canais 3/4 = guitarra seca (DI), mono duplicado**, ~18 dB
  abaixo. Exemplos em `local/audio_teste/`. Playback de 4 canais: função de 3/4 (re-amp?) não testada.

### Modo USB "Generic" (firmware 1.07; testado 07/12)
- Ligar segurando [MOD] = Generic; segurando [BOOSTER] = driver BOSS (vendor). Fica gravado no amp.
  Versão do firmware: ligar segurando [REVERB] (1.07 = BOOSTER verde, MOD/FX apagados, DELAY verde, REVERB laranja).
- No Generic o amp vira `0582:02f1`, **USB 1.1 full speed, USB Audio Class 1**, só 2 canais 16 bits 48 kHz
  (captura e playback), **SEM interface MIDI** (`amidi -l` vazio) → não dá para editar nada nesse modo,
  e a guitarra seca (canais 3/4) some. Inútil para o app editor; só serviria para gravar áudio sem editar.
  Captura funciona (`arecord -D hw:N,0 -f S16_LE -c 2 -r 48000`).

### Tentativas de captura que falharam
- Wireshark + USBPcap no Windows: só capturou descritores do Katana, nenhum dado
  (amp atrás de hubs ASMedia/Genesys + driver da Roland; causa exata desconhecida).
- API Monitor (rohitab, x86): gravou as estruturas MIDIHDR (tamanhos), mas não os bytes de lpData.

## Ferramentas
- `tools/katana.py`: cliente Linux (raw MIDI, acha o KATANA3 sozinho): `info`, `read ADDR N`, `listen`
  (liga modo editor e mostra notificações), `write ADDR XX` (só endereços confirmados), `patch N`,
  `fx` (estado + tipos por cor), `fx booster` (alterna), `fx mod on|off`, `fx delay verde|vermelho|amarelo`,
  `fx booster tipos`, `fx booster tipo t-scream [cor]`. Usa `data/katana_map.json` para nomes e permissão de escrita.
  Mensagens geradas conferem byte a byte com as do BTS na captura. Ainda não testado no amp.
- `tools/katana_probe.py`: varre Model IDs de 3 bytes com RQ1 (só leitura), direto em
  `/dev/snd/midiCND0`, sem dependências. `--dev`, `--model "00 00 xx"`, `--deep` (00 xx yy).
  Etapas `00 00 xx` e `--deep` (`00 xx yy`, só 3 endereços) **não responderam**.
  Padrão `--dev` desatualizado (C2D0); hoje o amp está em `/dev/snd/midiC0D0`.
- `tools/katana_gui.py`: GUI Tkinter de teste (usa tools/katana.py + data/katana_map.json + data/katana_ui.json). Abas:
  Painel (canal, AMP, 5 efeitos: liga, cor ativa, tipo por cor), Efeitos (todos os subparâmetros de
  BOOSTER, MOD, FX, DELAY, DELAY 2, REVERB, PEDAL FX, EQ 1/2, NS, SOLO, CONTOUR, SEND/RETURN, conforme
  o tipo escolhido) e Chain (9 ordens). Liga o modo editor e acompanha o painel pelas notificações.
  Passada só-leitura por todas as seções no amp real: todos os parâmetros lidos (06/12). Tipos de amp (ordem do layout do BTS, provável):
  ACOUSTIC, CLEAN, PUSHED, CRUNCH, LEAD, BROWN. Só uma ferramenta por vez abre o raw MIDI.
- `tools/gen_ui.py` → `data/katana_ui.json`: modelo de edição do BTS extraído de `local/bts_extract/html/export/item.json`
  (controle ↔ parâmetro: `pid` = "PATCH%GRUPO(n)%deslocamento LINEAR no grupo") e `layout.div`
  (rótulos, opções de select, listas/fórmulas de exibição "stringer"). Cada tipo de efeito tem uma
  página (`modfx-twah-page`, `delay-sde3000-page`…); o select de tipo tem `order` = tipo → página.
  Grupos-modelo (ex. `FX_DETAIL(1)`) são trocados pela instância da seção/cor (`subst`).
  Codificação: INTEGER1x7 = 1 byte; 2x7 = 2 bytes de 7 bits; 4x4 = 4 bytes de 4 bits (ex. DELAY TIME);
  valor guardado = valor mostrado + ofs. Também extrai as 9 ordens de CHAIN do `chain_config.js`.
- `tools/usbmon_sysex.py`: lê captura usbmon (pcap clássico, link type 189/220), extrai SysEx
  OUT ep 0x03 / IN ep 0x84/0x85, detecta empacotamento USB-MIDI (4 bytes) ou cru, e acha o
  tamanho do Model ID pelo checksum. Funcionou na captura real: `python3 tools/usbmon_sysex.py docs/capturas/cap.pcap --devnum 6`.
- `docs/capturas/cap.pcap` / `docs/capturas/cap_sysex.txt`: captura de 06/12/2026 (BTS conecta, GAIN no BTS, troca para
  patch 2 e 5, knob VOLUME físico).
- Captura no host (sem sudo depois da preparação): `sudo modprobe usbmon`,
  `sudo setfacl -m u:bartolek:r /dev/usbmon1` (some no reboot), usuário no grupo `wireshark`
  (sem `sg` no Manjaro: `echo 'exec dumpcap -i usbmon1 -F pcap -w docs/capturas/cap.pcap' | newgrp wireshark`).

## Próximos passos
1. ~~Model ID~~ (feito: `01 05 07`) e ~~empacotamento USB~~ (feito: USB-MIDI 4 bytes).
2. Confirmar no Linux sem BTS: devolver o amp ao host (desligar USB na VM), ler nome do patch
   com RQ1, ativar modo editor, ver notificações dos knobs.
3. Mapear endereços: notificações do painel com modo editor, diff de dumps do patch, arquivos .tsl.
4. ~~Escrever parâmetros~~: DT1 do tools/katana.py em GAIN `20 00 06 00` funcionou (3E→30 e alternando 05/50, releitura confirmou e o som muda,
   06/12). Amp não ecoa a própria escrita. Salvar no canal: implementado como o BTS (ver "WRITE do BTS"),
   **falta testar no amp**.
5. App: Android → página WebUSB no Chrome via OTG; iPhone → precisa BT-DUAL ou ponte (ESP32/Raspberry Pi).
   Usuário ainda não disse se o celular é Android ou iPhone.

## App: preferências de UI do usuário
- **Expo** (06/12): usuário não quer instalar Android Studio por enquanto. UI pode rodar no Expo Go; o USB
  (módulo nativo) exige *development build* — compilar na nuvem com EAS Build (precisa conta Expo) ou local só
  com JDK + Android SDK command-line tools. Máquina: Node 20 (nodejs-lts-iron) com npm 12 incompatível →
  atualizar para `nodejs-lts-krypton` (Node 24). JDK 21 e `adb` já instalados; sem Android SDK.
- **Projeto `app/`** (06/12, Expo SDK 58, RN 0.88, TypeScript, Node 24): `npm test` (node:test via tsx),
  `npm run typecheck`, `npx expo start` (Expo Go). Sem Expo Router por enquanto (uma tela).
  - `src/protocol/`: `sysex.ts` (RQ1/DT1/checksum/decode), `usbMidi.ts` (pacotes de 4 bytes + parser),
    `params.ts` (modelo do BTS via `src/data/ui.json`: endereço por cor, encode/decode, stringers),
    `katana.ts` (endereços confirmados, canais visíveis, `WRITABLE_PATCHES`, **`PATCH_WRITE_ENABLED`** =
    interruptor para desligar o gravar). Testes conferem com bytes da captura do BTS.
  - `src/transport/`: interface `Transport` (SysEx completos) + `MockTransport` (amp simulado em memória;
    guarda os 9 patches: PATCH_SELECT copia o gravado → temporário, PATCH_WRITE copia temporário → canal e
    responde como o amp; `silentCommands` simula amp sem resposta).
    `UsbTransport` (`src/transport/usb.ts`) usa o módulo local `modules/katana-usb` (Kotlin, ainda **não
    compilado/testado**): acha 0582:02F0, pede permissão, interface 3 alt 0, bulk OUT/IN, thread de leitura
    → evento `onData`; `write` recebe bytes já empacotados. `onStatus` avisa ligar/desligar do amp.
    `App.tsx`: USB se o módulo existe e o amp está ligado, senão simulado; tela de erro com "Tentar de novo".
    `plugins/withKatanaUsb.js`: intent-filter USB_DEVICE_ATTACHED + `res/xml/katana_device_filter.xml`
    (vendor 1410, product 752); conferido com `expo prebuild`. `expo-dev-client` instalado.
    **Testado no amp (06/12): conecta e funciona (USB verde).** Problema: depois de um tempo o
    bulk OUT passa a devolver −1 (log "bulkTransfer enviou -1 de 8 bytes"), mesmo fechando/reabrindo;
    só tirar o cabo resolve. O BTS não manda keep-alive (conferido no JS). Defesas no app: escrita com
    prazo (fila não trava), vigia (`ping` = RQ1 do patch atual após 5 s de silêncio e ao voltar do
    segundo plano) → reconecta sozinho (indicador "RECONECTANDO"); no nativo, ao falhar a escrita:
    CLEAR_FEATURE(ENDPOINT_HALT) nos dois endpoints + alt 1 → alt 0 e repete; erro traz diagnóstico
    (tempo da falha, último dado recebido, leitura viva). Causa ainda desconhecida.
  - `src/amp/`: `client.ts` (fila de leituras, conexão como o BTS, notificações), `state.ts` (hook
    `useKatana`: lê o painel, escreve na hora, knobs limitados a 1 escrita/40 ms por endereço), `effects.ts`.
    `save.ts` (`savePatch`: sequência do WRITE do BTS via `AmpClient.writeAndWait`; antes do PATCH_SELECT relê
    nome + AMP do canal para conferir; se o EXPORT não responder manda PREVIEW_MUTE 0 — o BTS não faz isso).
    Ação `savePatch` no `useKatana`: manda knobs pendentes, pausa o vigia, limpa o dirty, relê nomes.
  - `src/screens/PedalsScreen.tsx`: aba Pedais (chain lida do amp, seletor com blur, knobs da página do BTS).
    **Salvar** (07/12) = confirmação "Gravar no canal X?" → `savePatch` no canal atual; no PANEL abre a
    escolha do canal (`ChannelPicker.tsx`, também usado pelos Presets). Abas Pedais e **EQ e mais** funcionam.
  - `src/screens/EqTab.tsx` + `src/amp/eqModel.ts` (testado): EQ 1/2 (`20 00 4C/4E` SW/POS/TIPO, PEQ
    `50/52`, GE-10 `54/56` em sliders verticais), NS `58`, SOLO (`3A` com, `3C` EQ, `3E` delay do solo com
    SW próprio), CONTOUR (`40` ativo OFF/1–3, curvas `42/44/46`), SEND/RETURN `5A`. Lê tudo de uma vez.
  - **Aba Presets** (06/12, `src/screens/PresetsTab.tsx`, ainda não testada no celular): preset = patch
    inteiro (86 blocos, 2649 bytes, `src/amp/patch.ts` + `src/data/patch_blocks.json` de `tools/gen_app_data.py`).
    Tocar = `writeTemp` (DT1 no patch temporário, canais não mudam); segurar = renomear/apagar (Desfazer);
    "Guardar som atual" = `readPatch`; seta ↓ = copiar os 4 canais (só leitura, backup; canal que falhar não
    impede os outros); blocos ou lista (lembrado). **Gravar em canal** (07/12) = escolhe canal + confirma →
    `writeTemp` + `savePatch`. Arquivo `presets.json` via `expo-file-system` (**precisa recompilar o APK**):
    troca atômica (`.tmp` + move); ilegível/presets inválidos → cópia `presets-estragado-<ms>.json` antes de
    sobrescrever. Desfazer apagar devolve só o preset apagado (revisão 07/12, `presets.test.ts`).
    `AmpClient` agora espaça os envios no USB como o BTS (bytes/3125 s + 20 ms) — possível causa do travamento.
    `src/amp/panel.ts` = `loadPanel`/`readControls` sem React (testes).
  - `src/ui/`: `Knob` (normal e `compact`), `VSlider`, `EditableValue` (tocar no número para digitar).
    Botão **Reverter** (ícone, à esquerda do Salvar, só ativo com alterações, pede confirmação) = PATCH_SELECT
    do próprio canal atual (igual ao BTS; descarta knobs pendentes). **A confirmar no amp** que re-selecionar
    o mesmo patch descarta as edições.
    Transições com Reanimated 4 (`src/ui/motion.ts`): pedais/itens em cascata, seletor sobe, menu de canal
    cai, knobs trocam com fade, arco do knob anima (exceto arrastando), LED com transição de cor.
    **Tela cheia** (06/12): celular do usuário tem tela "infinita" com câmera na tela. App sem SafeAreaView
    global; topo e painel de knobs usam a largura toda; só a pedalboard e o seletor somam `insets` laterais.
    **Blur no Android** (expo-blur 58): padrão é `blurMethod: 'none'` (só translúcido). Precisa envolver o
    conteúdo de trás em `<BlurTargetView ref>` e passar `blurTarget={ref}` + `blurMethod="dimezisBlurView"`.
  - Ícone do app: `assets/icones/logo.jpg` (kanji 刀 branco, do usuário) → `tools/gen_app_icon.py` gera
    `app/assets/icon.png` e o ícone adaptativo (kanji a 48% no adaptativo e 64% no icon.png — `FG_SCALE`/`ICON_SCALE`; fundo `#141518`). Ícones só
    entram no APK depois de `npx expo prebuild -p android` + nova compilação.
  - **Configurações** (07/12, `src/screens/SettingsScreen.tsx`, engrenagem no topo → modal; ainda não testada no celular):
    navegação lateral: LINE OUT, GLOBAL EQ, USB, POWER AMP IN, MIDI (como a janela SYSTEM do BTS, mesmos rótulos/listas;
    só o que o 50 Gen 3 mostra), Preferências, Sobre (versão do app + identity). `src/amp/systemModel.ts` (endereço por
    memória, `when` = controle condicional), `src/amp/system.ts` (`useSystem`: lê os 18 blocos ao abrir, segue notificações
    `10 00 ..`, escreve na hora, knobs 1/40 ms via `throttle.ts`; não marca o patch como alterado). Mock responde SYSTEM.
    Preferências em `prefs.json` (`src/prefs/`): reduzir movimento (sistema/reduzir/normal → `MotionPrefs` em `motion.ts`,
    `ReducedMotionConfig` do Reanimated) e "Nome do Katana / Pedal real" (antes era estado local). `tools/gen_system.py` gera os
    dados; rodar de novo se o BTS mudar.
  - **Backup do amp** (08/12, Configurações → Backup; `src/amp/backup.ts` testado com o mock, `backupStore.ts`,
    `screens/BackupPage.tsx`; **não testado no amp**): JSON `katana-backup` v1 com o patch inteiro dos 4 canais + os 18
    blocos SYSTEM, em `Paths.document/backups/`. Restaurar canais = `loadDump` + `savePatch` (PATCH_WRITE) por canal;
    configurações = DT1 direto. Antes de restaurar guarda um backup automático do estado atual. Compartilhar (FileProvider
    do katana-player, cópia em `cache/export`) e Importar (document picker).
  - `tools/gen_app_data.py` (raiz) gera `app/src/data/` (ui.json, effects.json, icons.ts). Rodar de novo se
    `data/katana_ui.json`, `data/pedais.json` ou os ícones mudarem.
- **App Android em React Native** (decidido 06/12). USB: o Android não vê o amp como MIDI (classe FF) →
  módulo nativo Kotlin com UsbManager, interface 3, bulk OUT 0x03 / IN 0x84, pacotes USB-MIDI de 4 bytes.
- Processo de UI/UX combinado: contexto/tarefas → organização das telas → protótipo clicável (HTML com
  dados reais) → design system → teste com a guitarra → só então RN.
- Decisões (06/12): uso **em casa criando timbres** e **estudando/tocando junto** (não palco);
  tela principal = **pedalboard** (pedais na ordem da chain; toque liga/desliga, segurar abre os knobs;
  faixa do AMP embaixo; canal + Salvar no topo); estilo **misto** (pedais realistas na pedalboard, telas
  de ajuste limpas); orientação **paisagem**.
- **Amp do usuário = Katana-50 Gen 3: só 4 canais** (A: CH1, A: CH2, B: CH1, B: CH2 = patches 1, 2, 5, 6)
  + PANEL. CH3/CH4 (patches 3, 4, 7, 8) existem na memória mas ficam **ocultos** no app.
- Protótipo clicável (artifact de design, privado): https://claude.ai/artifact/LFxZwS9g728SeNDKtRdiLc
  — 844×390, abas no topo: **Pedais** (pedalboard na ordem da chain 3; toque no ícone = ajustar, botão
  embaixo = liga/desliga — aprovado), **EQ e mais** (EQ 1, EQ 2 [paramétrico ou GE-10 com sliders
  verticais], NS, SOLO [EQ/delay do solo], CONTOUR [OFF/1/2/3], SEND/RETURN), **Presets** (biblioteca no
  celular: buscar, filtrar por estilo, "Guardar som atual", tocar = carregar no amp, "Gravar em canal").
  Salvar (topo) grava no canal atual. DELAY 2 fica de fora por enquanto.
  Aba **Studio** (antiga Gravar, 06/12): faixa da música (LED liga/desliga, saída "Fone BT · atraso" →
  calibração tocando junto 8 vezes, Loop A–B, velocidade 50–150%, tom ±6, clique), forma de onda da
  música + da tomada, prévia da câmera (botão Vídeo/Só áudio), afinador (guitarra seca 3/4), lista
  Tomadas | Músicas (música lembra o timbre; tocar = carrega o timbre), "Adicionar música" (arquivo,
  link do YouTube, Compartilhar de outro app), exportar WAV/MP3/Vídeo com opção de misturar a música.
  Antes: que sai do amp pelo USB; contagem (Direto/Contar 4), base para tocar
  junto, forma de onda + medidor, lista de tomadas; cada tomada guarda o timbre usado ("Usar este timbre"),
  exportar WAV, apagar com Desfazer. Seletor de pedal tem switch "Nome do Katana" / "Pedal real".
  Tocar num pedal já selecionado abre o seletor de tipo.
  Transições (06/12): abas deslizam na direção da navegação, pedais/cards entram em cascata, seletor sobe
  de baixo, diálogos com zoom, knobs/LEDs/forma de onda animam; tudo curto (~0,2 s) e desligado com
  "reduzir movimento". Driver de áudio USB: **adiado** (usuário não quer fazer agora).
  **A confirmar**: o áudio USB do Katana também deve ser classe FF → no Android o áudio provavelmente
  precisa de módulo nativo (libusb/NDK com o fd do UsbManager, transferências isócronas), não da API de áudio.
- Ajustes (06/12): sem efeito de "afundar" nos botões; seleção da cor = sombra brilhante da própria cor (sem
  borda branca), botões de cor empilhados na vertical na extrema direita do painel; seletor de pedal = fundo com blur, item escolhido com sombra da cor do pedal (cores de
  `tools/gen_icons.py`; pedais escuros clareados); todos os 67 ícones no protótipo; tipos de AMP com desenho de amp;
  botões EQ 1/EQ 2 sem subtítulo (truncava); indicador de "alteração não salva" = bolinha azul sobreposta ao
  canto do botão do canal (nada pode deslocar o layout ao mudar de estado); valor do knob: toque → digita (Enter confirma, Esc cancela; aceita "1.3k", "2,5" etc., limita ao mín/máx).
- Cor de destaque: **azul** (#1F6FEB preenchimentos, #58A6FF texto/traços). Fundo escuro.
- Na UI, o pedal de referência aparece sem "(provável)" (a certeza continua só em `data/pedais.json`).
- Quer **ícones com imagens dos pedais oficiais** em que cada tipo de efeito se inspira
  (ex. BLUES DRIVE → BOSS BD-2, T-SCREAM → Ibanez Tube Screamer).
- `data/pedais.json`: os 67 tipos (booster, MOD/FX, delay, reverb) com pedal de referência, marca, certeza
  (29 têm referência; o resto é genérico BOSS) e nome de arquivo esperado em `assets/pedais/<slug>.png`.
  Referências vêm de conhecimento geral, não do BTS; as "prováveis" precisam de conferência.
- O BTS não tem fotos de pedais (só ícones de botão/cadeia em `local/bts_extract/html/images/`).
- Decisão (06/12): **desenhos próprios + fotos opcionais do usuário**. `tools/gen_icons.py` gera 67 SVG em
  `assets/icones/<secao>-<slug>.svg` (formato de pedal, cor aproximada do pedal de referência, nome do
  Katana, sem logos) e `assets/galeria.html`. Se existir `assets/pedais/<mesmo nome>.png`, usar a foto.
  Não baixar fotos oficiais em massa (direitos das marcas); fotos são trazidas pelo usuário, uso pessoal.

## Gravação (planejada)
- Plano e etapas de validação em `docs/planos/PLANO_GRAVACAO.md` (etapas 0–3 antes de construir). **07/12: etapas 0–3
  feitas, captura no celular via libusb FUNCIONA** (48 kHz, float32 × 4, 0 erros; 10 min com o editor em uso sem perdas).
  `tools/analisa_captura.py` analisa a captura crua ou um WAV do app (Python puro, `--wav` exporta o cru). Decidido (06/12):
  backing track no fone Bluetooth, guitarra no alto-falante do amp, USB só captura; app só para uso pessoal.
- **Captura de verdade (07/12, branch `feature/gravacao`, compila, falta testar no celular)**: núcleo C
  `audio_core.c` (anel SPSC, medidor, WAV, reparo; `npm run test:native` no PC) + `katana_audio.c` (JNI/libusb,
  thread USB → anel → thread de escrita) + `AudioCapture.kt`. Captura contínua com a aba Studio aberta; gravar
  liga/desliga a escrita (rampa 3 ms). WAV **float32 48 kHz**: `stereo+dry` (padrão: estéreo + `_seco.wav`),
  `stereo`, `quad`. Pasta `Android/data/com.katanaeditor.app/files/gravacoes/`. Eventos `onAudioLevel`
  (50 ms, com CPU/bateria) / `onAudioStatus`. Aba provisória `StudioTestTab.tsx` (+ `src/audio/`).
  Detalhes e roteiro de teste em `docs/planos/PLANO_GRAVACAO.md`.

## Studio (08/12, `app/src/screens/StudioScreen.tsx`; tag `v0.1.0` = versão antes dele)
- **Reorganizado (08/12 à noite, pedidos do usuário após testes)**: modos Tomadas | Looper (lembrados entre montagens,
  junto com a música; o modo Estudo foi criado e depois **removido** a pedido — o código do StudyPanel/A–B/treino/cortar
  continua em `StudySheet.tsx`, só `useStudy` segue em uso: timbre da música e BPM automático). Nenhuma tomada selecionada
  por padrão (tocar seleciona/deseleciona); tocar de novo na música = tirar (grava só a guitarra); ▶ grande toca o item da
  lateral (sem tomada escolhida = a música). Tomadas renomeáveis (`title` no `.sync.json`, segurar → Renomear / Usar o
  timbre); "▶ vídeo" na lista; transporte com ícones (câmera, exportar, lixeira). **Loops como música**: Músicas → "+ Loop"
  → `renderSession` (mix repetido até ~2 min) → `music.fromLoop` (sourceName `loop:<dir>`, de novo = atualiza). Sessões do
  looper com `title` (renomear em Sessões ou na lista de loops). Vídeo numa janela (`VideoSheetBody`), prévia pequena/grande
  (pref `videoPreview`); alinhamento fino e "ver vídeo" na janela Exportar; afinador na barra do pedalboard
  (`TunerButton.tsx`); Salvar = disquete; indicador DESCONECTADO; Presets com filtro de estilo num menu.
  **Calibração sem música**: clique sobre `silence.ts` com 8 s de aquecimento (`CAL_PRE_ROLL_S`) e depois devolve a música;
  no Looper ele sai do player durante a calibração (`whenIdle`). Configurações com Modal transparente (o opaco piscava).
  **Decoder**: WAV (`audio/raw`) não pede saída float (o repasse dizia float com bytes de 16 bits → NaN); testado com o loop.
- Layout do protótipo: faixa da música (liga na gravação, atraso do fone, A/B/Loop, vel, tom, clique), formas de onda
  (música: `KatanaPlayer.songPeaks`; tomada: `recordingEnvelope`; tocar nelas = pular — usar `pageX` + `measureInWindow`,
  o `locationX` do Android vinha errado), transporte, Tomadas | Músicas. Afinador e telas de teste antigas em janelas.
- Toda tomada tem `.sync.json` v2: timbre (patch inteiro lido do amp ao gravar; "Usar este timbre" = `loadDump`) + música/
  alinhamento. Mix (`_mix.wav`) feito ao parar; sem música = só a guitarra.
- **Exportar** (`exportTake` em `usePlayAlong.ts`, `Export.kt`): mix com a música (nível 0–100 %), só a guitarra ou seco;
  WAV 16 bits ou M4A (AAC-LC 192 kbps via MediaCodec; MP3 não, o Android não codifica). Arquivo em `cache/export`
  (limpo após 24 h) → Compartilhar (FileProvider `ExportFileProvider`, `<pkg>.katanaplayer.files`) ou Salvar em Música
  (MediaStore, `Music/Katana Editor`). Testado no celular (08/12): 86 s → mix 0,5 s + AAC 2 s. Ao codificar, esvaziar
  TODAS as saídas do MediaCodec por volta (tirando uma por vez ficava em tempo real).
- **Ajuste fino de ouvido** (08/12, linha "Alinhamento" do Studio): `nudgeMs` no `.sync.json` (somado ao atraso; + = música
  depois), −10/−1/+1/+10, mix refeito 350 ms após o último toque (`setNudge`, em fila) e a tomada continua do mesmo
  ponto. "Usar no fone" leva atraso+ajuste para `syncDelays` da saída (modo `ouvido`) e zera o ajuste da tomada
  (não testado no celular para não mudar a calibração do usuário).
- **Mix com velocidade/tom** (08/12, branch `feature/mix-velocidade`, mesclada na master; compila e passa nos testes do PC, **falta testar no
  celular**): `takeMap` dá a velocidade de cada ponto (`mapSpeeds`, quebra o trecho na troca de velocidade) e o
  `mixTake(..., {speeds, semis})` passa a música pelo mesmo Sonic do player (`MusicRender.kt`: blocos de 480, 100 ms de
  pré-rolagem, recomeça em saltos/loop). Atraso do Sonic (~20–25 ms) descontado com a **mesma estimativa do player**
  (`bufferedInputFrames` → `Timeline.produced`): a música entra onde o relógio diz que tocou, inclusive o viés que o
  player tem (a 0,5× o fone sai ~10 ms antes do relógio; o mix reproduz). Limite do WSOLA: cada ataque pode sair até
  ~1 período de pitch (2,5 ms no silêncio, ~10 ms num baixo) fora do lugar, ao vivo e no mix, e os cortes não se repetem
  iguais (o Sonic do player começou noutro ponto). Testes `MusicRenderTest` (JVM): clique seco 0,8/1,25/±3 st → média
  < 0,6 ms, 80 %+ a < 2 ms, máx ~3 ms; contra o player simulado com fundo tonal → diferença média < 2 ms. `mixProblem`
  só bloqueia música que não tocou ou tom mudado no meio (`pitchEnd` no `.sync.json`; o tom não está no relógio);
  `canMixSong` recalcula (tomadas antigas passam a misturar). Mix com Sonic é mais lento que o direto (estimar ~20–50× o
  tempo real no celular).
- **Vídeo da câmera** (08/12, branch `feature/camera`, mesclada na master em 08/12; compila, testes do PC ok, **nada
  testado no celular**). Resolução escolhida em Configurações → Preferências (`videoQuality` 720p/1080p/4K, padrão 720p). Biblioteca: **expo-camera 58** (`CameraView` = CameraX; pacote
  do SDK, plugin de permissões, sem worklets/Nitro; o vision-camera não daria o instante do 1º quadro de graça
  também). Studio → canto do painel da forma de onda (`src/video/VideoCorner.tsx`): "Só áudio"/"Vídeo", prévia 128×72,
  ⟲ troca de câmera (frontal padrão), "▶ vídeo" abre `<tomada>_video.mp4` no player do Android (`openFile`).
  `useTakeVideo.ts`: com vídeo, `recordAsync` primeiro e a tomada (com a música) só sai no 1º evento de progresso (até
  2 s); parar a tomada para a câmera. Depois: `<tomada>_cam.mp4` (cru, com microfone; katana-usb `adoptCameraFile`),
  `<tomada>.video.json`, espera o `_mix.wav` e monta `<tomada>_video.mp4` (`KatanaPlayer.muxVideo`: vídeo copiado sem
  recodificar a partir de um quadro-chave + mix em AAC; o microfone não entra). Exportar ganhou **"Vídeo (MP4)"** com o
  conteúdo escolhido (mix/guitarra/seco; `exportVideo.ts`); Salvar põe em `Movies/Katana Editor`. Apagar a tomada
  apaga os vídeos. **Alinhamento** (D = tempo do vídeo em que a tomada começa; `videoSync.ts` + `VideoSync.kt`):
  (1) relógio comum — `startNs` da tomada × min(chegada − duração) dos eventos `onRecordingProgress` (`KatanaPlayer.nowNs`
  = System.nanoTime), janela de −0,3/+0,8 s; (2) som — ataques (subida de energia em dB, 1 ms) do microfone × da tomada e do
  seco, correlação na janela (JVM com sala simulada: erro < 0,3 ms, confiança ~0,4; outra tomada ~0,01; limiar 0,12);
  (3) sem microfone/confiança baixa = só relógio (erro de dezenas a centenas de ms). Precisão esperada com som: o
  sincronismo áudio×vídeo do próprio MP4 da câmera (±1 quadro, ~33 ms) + priming do AAC do microfone (até ~45 ms, a
  medir) + ~3 ms/m de distância do amp. Microfone exige permissão RECORD_AUDIO (pedida ao ligar o vídeo).
  `node_modules` do worktree: expo-camera instalado só nele (resto = links para o da pasta principal); na master rodar
  `npm install` depois de mesclar. **Testar no celular:** (a) permissões e prévia frontal/traseira em paisagem; (b) gravar
  10 s com vídeo: a música começa ~0,3–0,8 s depois do toque; `_cam.mp4`/`_video.mp4` aparecem e "▶ vídeo" abre; (c) bater
  palmas/abafar cordas forte no começo e conferir no `_video.mp4` se o som bate com a imagem (anotar `offsetMs`, `method`,
  `confidence` do log `[vídeo]` e do `.video.json`; se sempre adiantado/atrasado um valor fixo, compensar no `VideoSync`);
  (d) com o amp baixo/fone (microfone não ouve): cai para "relógio", ver o erro; (e) exportar Vídeo (MP4) com mix 50 % e
  só guitarra, Compartilhar e Salvar (Filmes); (f) vídeo de 3–5 min: tempo de montar, tamanho, memória; (g) negar o
  microfone: grava sem som e alinha pelo relógio; (h) trocar de aba gravando (a tela desmonta: o vídeo se perde).

## Estudo com a música (08/12, Studio → botão "Estudo"; `screens/StudySheet.tsx`; não testado no celular)
- **BPM automático** (`Tempo.kt`, `KatanaPlayer.analyzeTempo`): ataques a cada 10 ms (graves <150 Hz + agudos >2 kHz, log,
  subida), autocorrelação 60–200 BPM com peso em 120 e reforço do 2× lag, refino do período pela grade, fase = grade
  com mais ataques. Em janelas de 20 s: mediana das confiáveis e refino só no trecho que bate (±3 %); `tempoRange`
  guarda a faixa (música que muda de andamento). Testes JVM `TempoTest` (sintético 76–142 BPM: < 0,05 BPM, fase < 7 ms;
  `TEMPO_WAV=arquivo.wav` analisa um real — backing do solo de Stairway: intro ~86, depois 97–99 → 99,2 BPM, batida em
  390 ms). Música sem BPM é analisada sozinha ao carregar; "Detectar BPM" e "Batida 1 aqui" no Estudo.
- **Treino de velocidade** (`player/trainer.ts` testado + `useSpeedTrainer`): loop A–B começa em X %, sobe Y % a cada N
  voltas até a meta (volta detectada pela posição voltando ao começo do loop).
- **Cortar a música** (Estudo → "Cortar a música"; `KatanaPlayer.trimSong` + `trimmedSong` em `library.ts`, testado):
  usa o trecho A–B da faixa (ou só tirar começo/fim) e grava uma música nova `music/corte_<ms>.wav` (WAV 16 bits do
  cache decodificado, rampa de 10 ms nas pontas cortadas, cache já pronto); herda BPM (batida deslocada), timbre e loop
  (se couber). A original fica (as tomadas antigas usam ela no mix). Não testado no celular.
- **Timbre da música** (`Song.timbre`, patch inteiro): "Guardar o som atual"; ao carregar a música vai para o amp
  (`loadDump`, sem gravar em canal), uma vez por música (`appliedTimbreFor`).

## Rotina de estudo (08/12, EXPERIMENTAL; aba com ícone de calendário; `screens/RoutineScreen.tsx`, `src/routine/`)
- Do e-book do usuário (`assets/ebook_removed.pdf`, curso de 30 min/dia): 3 blocos (técnica, harmonia, vocabulário),
  ciclo A (posições: escalas e tríades) → B (conexão e ritmo) → C (expressão, 2 cordas, ouvido) → livre. Textos resumidos
  com palavras nossas em `routine/model.ts` (`DAYS`); plano da semana (tom maior/menor, 2 formas CAGED da escala, 2 de
  acordes, grupo de tríades, par de cordas), progresso em `routine.json` (dia de hoje, BPM por exercício, sessões).
- Ferramentas: 2 digitações sorteadas das 24 permutações, braço 0–15 com a escala + regiões CAGED **aproximadas**
  (`cagedRegion`; menor = região da forma maior equivalente da relativa), tríades do campo no grupo de cordas (3 inversões
  em cores), campo harmônico + progressão sorteada, divisões 1–4 por tempo. Sessão: cronômetro por exercício, Próximo,
  registra e passa para o próximo dia.
- **Escalas e modos** (08/12, pedido do usuário; não está no e-book): escala da semana = maior, menor, pentatônica maior/menor,
  blues ou um dos 7 modos (`SCALES`, `harmonicField` com graus alterados ♭III etc., `parentMajor` = escala-mãe dos desenhos,
  nota característica em laranja no braço). **Dia D** (liga/desliga no plano, padrão ligado): 5 desenhos da pentatônica,
  sequências, modo da semana, modos paralelos, improviso modal com vamp. Arquivo antigo com `minor` vira `scale`.
- Metrônomo (`routine/metronome.ts`): o clique nativo só toca com algo carregado → WAV de silêncio de 20 s (cache) em loop
  com nº inteiro de tempos. Tira a música do Studio (escolher de novo lá). Testes: `routine/model.test.ts`.

## Looper (08/12, branch `feature/looper`, mesclada na master em 08/12; compila e passa nos testes do PC, **falta testar no celular**)
- Studio → seletor **Tomadas | Looper** no topo (`StudioScreen.tsx` → `LooperView.tsx`; lógica em `src/looper/`).
  Looper de pedal: a 1ª camada define o loop; REC com o loop tocando arma a próxima camada para a **volta seguinte**
  (1 camada = 1 volta); REC durante a gravação enfileira mais uma (mesma tomada, sem buraco); ■ = Parar (a camada
  termina ali, a fila é cancelada; sem gravação, pausa). Modos: **Compassos** (N compassos no BPM, metrônomo e
  contagem de 1 compasso: o player começa na batida 1 do último compasso, `countInStart`) e **Livre** (REC abre,
  REC fecha; o loop começa a tocar no tempo de quem fechou, `freeStartFrame`). Por camada: volume, mudo, solo,
  timbre (patch lido do amp ao armar; "Timbre" = `loadDump`), ajuste fino (refaz o recorte), apagar; desfazer/refazer.
- **Motor**: `PlayerEngine` em modo looper (`looperLoad(L)`): `LayerMixer.kt` soma N camadas float estéreo (WAV
  mapeado na memória) em loop [0, L) sem Sonic; ganho/mudo/entrada/saída em rampa de 10 ms (camada nova entra de onde
  o cursor estiver). Relógio igual ao da música (cada volta = salto no registro); `looperInfo()` conta as voltas
  ouvidas (`pass`, `wrapNs`); `setClickPasses(n)` = clique só nas primeiras n voltas depois do seek (contagem).
- **Alinhamento** (`align.ts`): a volta é achada no registro do relógio (`fitClock`, trecho que começa no quadro 0
  perto do instante da volta); posição p ouvida em h(p) → capturada em h(p) + atraso da saída (`syncDelays`, o mesmo
  do tocar junto) + ajuste fino → quadro da tomada pela taxa da captura. `LoopFiles.cut` recorta com Hermite (deriva
  ~10 ppm), emenda do loop = os últimos 5 ms viram em rampa o que tocava antes da volta (pré-rolagem), Parar no meio =
  rampa + silêncio. Recorte da tomada **enquanto ela cresce**: `KatanaUsb.recordingClock()` (C `ac_engine_rec_clock`)
  dá início/quadros/fim da gravação em andamento; corta `delay + 300 ms` depois do fim da volta.
- **Persistência**: `gravacoes/loop_AAAAMMDD_HHMMSS/` com `session.json` (ajustes, tamanho, camadas, refazer),
  `layer_<id>.wav` (float 32 estéreo, L quadros) e as tomadas cruas `rec_<n>.wav` (gravadas lá com
  `startRecording({ subdir })`; ficam para refazer o recorte; somem quando nenhuma camada usa). Funções de arquivo no
  katana-player (`looperNewSession/Sessions/ReadText/WriteText/Delete`, só dentro de `loop_*`).
- **Exportar**: `looperExport` = mix das camadas (volume/mudo/solo) repetido 1–16×, normaliza se passar de 0 dBFS,
  rampa de 30 ms no fim → WAV 16 bits ou M4A → Compartilhar / Salvar em Música.
- Sair do Looper/Studio ou ir para segundo plano: Parar nas camadas abertas, recorta o que deu, fecha a tomada,
  `unload` (de volta em Tomadas a música é recarregada). Calibração do atraso só em Tomadas (precisa de música).
- Testes: `src/looper/looper.test.ts` (tamanho/contagem, ganhos, desfazer, session.json, volta no relógio simulado
  com deriva/pausa, agenda) e `LooperTest.kt` (soma, mudo, emenda sem clique, camada entrando no lugar certo, recorte
  com deriva e emenda, Parar, arquivo crescendo, exportação).

## Afinador (07/12; ligado à captura e à aba Studio → Afinador; **testado no amp com a guitarra: OK**)
- **Ligação (07/12):** `audio_core` ganhou uma derivação `tap` (thread de escrita, quadros já saneados);
  `katana_audio.c` liga `tuner_tap` → `tuner_push(x + 2, n, 4)`; JNI `nativeTunerConfig`/`nativeTunerRead`;
  Kotlin emite `onTuner` (~20/s, no laço do medidor) e `setTuner(on, a4, cordas, fmin)`. CMake do
  `katana-usb` faz `add_subdirectory(native/tuner)`. Hoje: Studio (`StudioScreen.tsx`) → janela Afinador (antes era aba de `StudioTab.tsx`, removida;
  a captura fica ligada enquanto a aba está aberta; Música = `PlayerTestScreen` do backing track).
- **Motor em C** `app/native/tuner/` (`tuner.h`/`tuner.c`, C99, sem alocação, `tuner_t` ≈ 74 KB): roda na thread
  da captura USB, só o resultado vai ao JS (~31 eventos/s). Usa o **canal 3** (seco): `tuner_push(&t, buf + 2,
  quadros, 4)` → se > 0, `tuner_result(&t, &r)` (`active`, `hz`, `midi`, `cents`, `confidence`, `level_db`,
  `string_index`/`string_cents`). `tuner_set_reference` (A4 430–450), `tuner_set_tuning` (cordas em MIDI; 0 = cromático).
  `CMakeLists.txt` = lib estática `katana_tuner` para o NDK (ligada no `katana-usb` via `add_subdirectory`).
- Algoritmo: DC + passa-baixa 2 kHz → YIN em 12 kHz (quadro 60 ms, 50–1400 Hz) → refinamento em 48 kHz com
  passa-baixa em 1,25×f0 (sem ele a inarmonicidade da corda grave puxa ~7 cents para cima) → gate −65 dBFS
  com histerese (ruído do canal seco ~−90; notas −35 a −50) → confirmação em 2 análises, suavização adaptativa
  em cents, nota com histerese. Detalhes no topo de `tuner.c`.
- Testes: `make -C app/native/tuner test` (= `npm run test:tuner`): 90 notas sintéticas (cordas soltas ±45 c,
  casas 0–12 da 1ª e 6ª, Drop D/C, B1, A1, A4 430–450, fundamental fraca, inarmônica, zumbido 60 Hz): erro máx
  0,77 cent em regime, nenhum erro de oitava, ±3 c em ~113 ms (pior 220), ±1 c em ~230 ms; silêncio/ruído nunca ativa.
- `build/tuner_wav arquivo.wav|.raw [-v]` roda sobre gravações (segmentos de nota). Nas gravações reais: nota
  solta sustentada lê estável (A2 +4,8 c, tremor 0,2 c); **power chord lê a periodicidade comum, uma oitava abaixo
  da tônica** (A5 → A1, D5 → D2) e acorde de cordas soltas lê E2 oscilando — esperado num afinador monofônico.
  600 s de áudio em ~1 s de CPU no PC.
- JS: `src/tuner/notes.ts` (notas, afinações, corda mais próxima, `fromNative`), `src/ui/Tuner.tsx` (props
  `{hz, note, cents, confidence, active, tuning?, a4?}`), `src/screens/TunerTab.tsx` (Studio → Afinador; simulado só sem amp/captura).
  Ao escolher uma afinação, recriar o motor com `fmin` = `tuningFmin()` (4 semitons abaixo da corda mais grave):
  no trecho de power chord (A5) a leitura passa de A1 para A2 (`tuner_wav --fmin 65.4`).

## Nuvem (09/12, app; compila e passa nos testes do PC, **nada testado no celular nem contra o backend real**)
- Contrato em `backend/api/openapi.yaml`; plano em `docs/planos/PLANO_BACKEND.md` (seção App). Tudo opcional: endereços vazios
  (padrão) = app 100 % local. Código em `app/src/cloud/` (`client.ts`, `auth.ts`, `session.ts`, `presetSync.ts` +
  `presetSyncService.ts`, `takeUpload.ts` + `cloudTakes.ts`, `posts.ts`, `report.ts`, `logRing.ts`, `screenshot.ts`,
  `native.ts`) e telas `screens/CloudPage.tsx`, `ReportPage.tsx`, `TakeCloudPanel.tsx`, `cloudUi.tsx`.
- Configurações → Nuvem (URL da API, domínio do Cognito, client id `app`; Entrar/Sair; presets; posts) e → Reportar bug /
  ideia (atalho: segurar a engrenagem). Presets: ícone de nuvem na aba. Studio: ícone de nuvem no transporte / segurar a
  tomada → janela Nuvem (enviar M4A + vídeo, publicar no Instagram); ☁ na lista.
- Arquivos novos no celular: `presets-sync.json`, `cloud-takes.json`; tokens no expo-secure-store.
- **Pacotes nativos novos → recompilar o APK** (`npx expo prebuild -p android` + build): expo-auth-session,
  expo-web-browser, expo-secure-store, expo-crypto, expo-linking, expo-application, expo-device, react-native-view-shot.
  `app.json` ganhou `scheme: "katana"`. APK antigo continua abrindo (os módulos são carregados só se existirem).
- **Testar no celular** (depois do deploy em dev): Entrar (código por e-mail, oferecer passkey, volta para o app por
  `katana://auth`), Testar conexão, fechar e reabrir o app (continua conectado), Sair; presets em 2 aparelhos (ou app +
  `katana-cli presets`), modo avião (fila e ícone riscado), conflito; enviar tomada com e sem vídeo (progresso, ☁, erro
  sem rede + Tentar de novo); publicar agora e agendar; reporte de bug com log e print (conferir no `katana-cli reports
  show`), e de ideia.

## Documentação
- `README.md` (raiz) e `docs/` (arquitetura, protocolo, áudio, looper, dados, pastas no Android, telas, testes; diagramas
  Mermaid). Atualizar junto quando a arquitetura/formatos mudarem.

## Regras
- Só enviar escritas (DT1) ao amp depois de confirmar endereço; preferir leituras (RQ1) na exploração.
  O mapa oficial do BTS (`data/katana_map.json`) conta como confirmação; `tools/katana.py write` bloqueia o resto.
- Não testar PATCH_WRITE / PATCH_INIT / PATCH_CLEAR sem o usuário pedir (sobrescrevem canais salvos).
