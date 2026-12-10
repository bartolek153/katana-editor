# Protocolo USB / SysEx do Katana Gen 3

Tudo aqui foi descoberto por engenharia reversa: captura `usbmon` do BOSS Tone Studio (BTS) conversando
com o amp, leitura do JavaScript embutido no BTS (`address_map.js`, `patch_controller.js` etc.) e testes no
amp real. O que ainda **não foi testado no amp** está marcado.

Código de referência: `app/src/protocol/` (`sysex.ts`, `usbMidi.ts`, `katana.ts`, `params.ts`),
`app/src/amp/client.ts`, `app/src/amp/save.ts`, `app/modules/katana-usb/.../KatanaUsbModule.kt` e, no PC,
`tools/katana.py`.

## 1. USB

| Item                  | Valor                                                                           |
| --------------------- | ------------------------------------------------------------------------------- |
| VID:PID               | `0582:02F0` ("KATANA3"), modo USB padrão (driver BOSS)                          |
| Classe do dispositivo | `FF` (vendor-specific): **não** é USB-MIDI nem USB Audio class compliant        |
| Interface 1           | áudio playback, alt 1, iso OUT `0x0D` (não usada pelo app)                      |
| Interface 2           | áudio captura, alt 1, iso IN `0x8E`, 4 canais float32 48 kHz                    |
| Interface 3           | MIDI. Alt 0: bulk OUT `0x03` / bulk IN `0x84`. Alt 1: interrupt `0x03` / `0x85` |

O app usa a interface 3 **alt 0**. No Linux o `snd-usb-audio` reconhece o amp (porta `KATANA3 MIDI 1` em
`amidi -l`), por isso as ferramentas Python funcionam sem driver.

> Modo "Generic" (ligar o amp segurando [MOD]) troca o PID para `02F1`, vira USB Audio Class 1 de 2 canais
> 16 bits e **some a interface MIDI**: inútil para o editor. Ligar segurando [BOOSTER] volta ao modo BOSS.

### 1.1 Empacotamento USB-MIDI

Só o descritor é proprietário; os dados nos endpoints bulk são **eventos USB-MIDI padrão de 4 bytes**, cabo 0:

| CIN (nibble baixo do 1º byte) | Significado | Bytes MIDI no evento |
|---|---|---|
| `4` | SysEx começa ou continua | 3 |
| `5` | SysEx termina com 1 byte | 1 |
| `6` | SysEx termina com 2 bytes | 2 |
| `7` | SysEx termina com 3 bytes | 3 |

Exemplo (identity request `F0 7E 7F 06 01 F7`):

```text
04 F0 7E 7F   07 06 01 F7
```

`packSysEx` empacota; `UsbMidiParser.feed` remonta SysEx completos a partir de transferências quebradas em
qualquer ponto (guarda estado entre chamadas).

## 2. SysEx Roland

| Campo | Bytes |
|---|---|
| Fabricante Roland | `41` |
| Device ID | `10` |
| **Model ID** | **`01 05 07`** (3 bytes) |
| Comando | `11` = RQ1 (pedido de leitura), `12` = DT1 (dados / escrita) |
| Endereço | 4 bytes de 7 bits |
| Tamanho (só RQ1) | 4 bytes de 7 bits |

```text
RQ1  F0 41 10 01 05 07 11 [a a a a] [s s s s] cs F7
DT1  F0 41 10 01 05 07 12 [a a a a] [dados ...] cs F7
cs = (128 - (soma(endereço + tamanho_ou_dados) mod 128)) mod 128
```

Endereços e tamanhos são números de 28 bits escritos em 4 bytes de 7 bits. Para somar deslocamentos o
código converte para linear (`nibble`) e volta (`u32`), como o `converter.js` do BTS.

Exemplo conferido com a captura do BTS (PATCH_WRITE no canal 2):
`F0 41 10 01 05 07 12 7F 00 01 04 00 02 7A F7` (soma `7F+00+01+04+00+02 = 0x86`; `128 - 6 = 0x7A`).

### 2.1 Identity

- Pedido: `F0 7E 7F 06 01 F7`
- Resposta do 50 Gen 3: `F0 7E 10 06 02 41 07 05 00 00 05 00 00 00 F7`
- Byte 10 = código do modelo (tabela do BTS, `model_info.js`): `05` KATANA-50, `06` 100, `07` 100/212,
  `08` HEAD, `09` Artist, `0A` 50 EX, `0B` Artist HEAD. A tela Sobre mostra a resposta; o backup guarda o modelo.

### 2.2 Respostas e notificações

- Uma leitura grande chega em **várias mensagens DT1 com endereços seguidos**; o `AmpClient` junta até
  completar o tamanho pedido.
- Com o **modo editor** ligado (`7F 00 00 01 = 01`), o amp manda DT1 sozinho quando algo muda no painel
  (knob, botão, troca de canal). O amp **não** ecoa as escritas feitas pelo próprio app.
- O knob MASTER não gera notificação (é global, fora do patch).

## 3. Mapa de endereços (principal)

O mapa completo (2463 parâmetros do patch, SYSTEM, SETUP, TEMP, COMMAND) é gerado do BTS por `tools/gen_map.py`
em `data/katana_map.json`; o app usa `app/src/data/ui.json`, `system.json` e `patch_blocks.json`.

### 3.1 Comandos e estado

| Endereço | Tam. | Nome | Uso |
|---|---|---|---|
| `00 00 00 00` | 2 | patch atual | `00 nn`. O amp notifica aqui ao trocar de canal |
| `7F 00 00 00` | 1 | EDITOR_LEVEL | o BTS lê ao conectar |
| `7F 00 00 01` | 1 | EDITOR_MODE | DT1 `01` liga o modo editor (notificações) |
| `7F 00 01 00` | 2 | PATCH_SELECT | DT1 `00 nn` troca de canal |
| `7F 00 01 04` | 2 | PATCH_WRITE | DT1 `00 nn` grava o patch temporário no canal `nn` (**não testado no amp**) |
| `7F 00 01 06` | – | PATCH_INIT | não usado (sobrescreve canal) |
| `7F 00 01 0E` | – | PATCH_CLEAR | não usado (sobrescreve canal) |
| `7F 01 01 01..05` | 1 | CMDID_SW_* | estado/LED dos botões de efeito (o amp manda após trocar de canal) |
| `7F 01 01 09` | 1 | PREVIEW_MUTE | `01` muta durante a gravação |
| `7F 01 01 0A` | 2 | EXPORT | `40 nn` conclui a gravação do canal `nn` e desmuta |

Números de patch: `0` PANEL, `1–4` A: CH1–CH4, `5–8` B: CH1–CH4. **O Katana-50 Gen 3 só tem 2 canais por
banco**: o app mostra PANEL, A: CH1, A: CH2, B: CH1, B: CH2 (patches 0, 1, 2, 5, 6); 3, 4, 7, 8 ficam ocultos.

### 3.2 Patch

| Endereço | Tam. | Conteúdo |
|---|---|---|
| `20 00 00 00` | 16 | nome do patch temporário (ASCII, completado com espaços) |
| `20 00 02 00` | 1 | CHAIN (0–8, ordem dos blocos) |
| `20 00 04 00` | 5 | cor ativa de BOOSTER, MOD, FX, DELAY, REVERB (`0` verde, `1` vermelho, `2` amarelo) |
| `20 00 06 00` | 10 | AMP: `00` GAIN, `01` VOLUME, `02` BASS, `03` MIDDLE, `04` TREBLE, `05` PRESENCE, `06` POWER, `07` tipo, `08` RESONANCE, `09` variação |
| `20 00 08 00` | 6 | liga/desliga: BOOSTER, MOD, FX, DELAY, DELAY 2, REVERB |
| `20 00 0A+2v 00` | 8 | BOOSTER da cor `v` (tipo + parâmetros) |
| `20 00 10+2v 00` / `20 00 16+2v 00` | – | tipo de MOD / FX da cor `v` |
| `20 00 1C..26` | 128 + 97 | detalhes de MOD/FX (`FX_DETAIL(1–6)`) |
| `20 00 28+2v 00` | – | DELAY da cor `v` (`2E/30/32` = DELAY 2) |
| `20 00 34+2v 00` | – | REVERB da cor `v` |
| `20 00 3A..46` | – | SOLO, CONTOUR |
| `20 00 4C..58` | – | EQ 1/2 (paramétrico ou GE-10), NS |
| `20 00 5A 00` | – | SEND/RETURN |
| `20 01 1C 0n` | 1 | posição gravada do knob de efeito `n` |
| `20 10 00 00 + n × 00 10 00 00` | – | patch gravado `n` (mesmo layout do temporário); `21 20 00 00` = PREVIEW |

Um **patch inteiro** = 86 blocos de `20 00 00 00` a `20 01 1E 00`, **2649 bytes** (`patch_blocks.json`). É o
que um preset, o backup e o "timbre" de uma tomada guardam.

Valores com deslocamento de exibição: valor guardado = valor mostrado + `ofs` (ex.: BOOSTER BOTTOM −50..50,
`ofs` 50). Codificações do BTS: `INTEGER1x7` (1 byte), `2x7` (2 bytes de 7 bits), `4x4` (4 bytes de 4 bits,
ex.: DELAY TIME). Ver `params.ts`.

### 3.3 Globais e espelhos

| Endereço | Conteúdo |
|---|---|
| `10 00 xx 00` | SYSTEM (LINE OUT, GLOBAL EQ, USB, POWER AMP IN, MIDI...). DT1 direto, sem comando de gravar. **Escrita não testada no amp.** |
| `30 00 00 00` | INPUT_MODE |
| `30 00 02 0n` | espelho das posições dos knobs de efeito |

## 4. Sequências

### 4.1 Conexão

O BTS, ao conectar, faz: identity → RQ1 `7F 01 02 02` → RQ1 `7F 00 00 00` → DT1 `7F 00 00 01 = 01` →
nomes → patch atual → dump do patch → `10 00 ..` → `30 00 ..`. O app faz a parte necessária:

```mermaid
sequenceDiagram
  autonumber
  participant UI as Tela
  participant K as useKatana
  participant C as AmpClient
  participant N as katana-usb
  participant A as Katana

  UI->>K: monta o app
  K->>C: connect()
  C->>N: open() - permissão, interface 3 alt 0
  C->>A: Identity Request F0 7E 7F 06 01 F7
  A-->>C: Identity Reply ... 41 07 05 ... F7
  C->>A: DT1 7F 00 00 01 = 01 - modo editor
  loop 5 canais visíveis
    C->>A: RQ1 nome do patch n, 16 bytes
    A-->>C: DT1 nome
  end
  K->>C: loadPanel()
  C->>A: RQ1 00 00 00 00, nome, CHAIN, cores, switches, AMP, tipos por cor, PEDAL FX
  A-->>C: DT1 respostas
  K-->>UI: status ready, panel
```

### 4.2 Edição de um parâmetro

```mermaid
sequenceDiagram
  participant UI as Knob
  participant K as useKatana
  participant C as AmpClient
  participant A as Katana

  UI->>K: writeControl - valor novo
  Note over K: no máximo 1 escrita a cada 40 ms por endereço, a última sempre vai
  K->>K: marca alterado - bolinha azul no canal
  K->>C: write(endereço, bytes)
  Note over C: fila única, espera bytes/3125 s + 20 ms desde o envio anterior
  C->>A: DT1 endereço dados cs
  Note over A: não ecoa a própria escrita
```

### 4.3 Notificações do painel

```mermaid
sequenceDiagram
  participant A as Katana
  participant C as AmpClient
  participant K as useKatana
  participant UI as Tela

  A->>C: DT1 espontâneo, ex. 20 00 06 00 = GAIN
  C->>K: onNotify(endereço, dados)
  alt endereço 00 00 00 00 - troca de canal
    K->>K: limpa alterado
  end
  Note over K: agrupa rajadas, relê 150 ms depois da última
  K->>C: loadPanel()
  C->>A: RQ1 ...
  A-->>C: DT1 ...
  K-->>UI: painel atualizado
```

### 4.4 Trocar de canal e Reverter

O BTS não tem comando de "descartar edições": clicar no patch atual manda PATCH_SELECT de novo. O botão
**Reverter** do app faz o mesmo (**a confirmar no amp** que isso descarta as edições).

```mermaid
sequenceDiagram
  participant UI as Menu do canal
  participant K as useKatana
  participant A as Katana

  UI->>K: selectPatch(nn)
  K->>K: descarta knobs pendentes
  K->>A: DT1 7F 00 01 00 = 00 nn
  A-->>K: DT1 00 00 00 00 = 00 nn
  A-->>K: DT1 7F 01 01 01..05 - LEDs dos efeitos
  K->>A: RQ1 do painel
  A-->>K: DT1 ...
```

### 4.5 Gravar no canal (PATCH_WRITE + EXPORT)

Mesma sequência do WRITE do BTS (`patch_controller.js`), implementada em `src/amp/save.ts`.
**Ainda não testado no amp.** Prazo de resposta: 15 s (o do BTS).

```mermaid
sequenceDiagram
  autonumber
  participant UI as Salvar
  participant S as savePatch
  participant A as Katana

  UI->>S: savePatch(nn, nome)
  S->>A: DT1 20 00 00 00 = nome, 16 ASCII
  S->>A: DT1 7F 00 01 04 = 00 nn - PATCH_WRITE
  A-->>S: DT1 7F 00 01 04 - confirmação
  alt sem resposta em 15 s
    S->>A: RQ1 nome e AMP do canal nn - confere se gravou
    S-->>UI: erro, dizendo se o canal parece gravado
  end
  S->>A: DT1 7F 01 01 09 = 01 - PREVIEW_MUTE
  S->>A: DT1 7F 01 01 0A = 40 nn - EXPORT
  A-->>S: DT1 7F 01 01 0A - confirmação
  alt sem resposta
    S->>A: DT1 7F 01 01 09 = 00 - desmuta, o BTS não faz isso
    S-->>UI: erro
  end
  S->>A: RQ1 nome + AMP do canal e do temporário - conferência
  S->>A: DT1 7F 00 01 00 = 00 nn - PATCH_SELECT
  Note over S,A: 500 ms depois relê nomes e painel, como o BTS
```

O app só grava nos canais 1, 2, 5 e 6 (`WRITABLE_PATCHES`); o BTS também deixa gravar no PANEL.
`PATCH_WRITE_ENABLED = false` desliga tudo isso.

### 4.6 Carregar um preset (som atual, sem gravar)

`writeTemp` manda um DT1 por bloco (86) no patch temporário `20 00 ..`. Os canais gravados não mudam; o
canal fica marcado como alterado. Usado por Presets, "Usar este timbre" (tomadas, camadas do looper) e
timbre da música.

### 4.7 Vigia e reconexão

Problema observado no aparelho: depois de algum tempo o bulk OUT passou a devolver −1 e só tirar o cabo
resolvia; mais tarde também se viram quedas de USB ligadas ao cabo/conector. Defesas:

```mermaid
flowchart TD
  T["A cada 2,5 s<br/>ou ao voltar do segundo plano"] --> Q{"Amp quieto há mais de 5 s<br/>ou volta do 2º plano?"}
  Q -- "não" --> T
  Q -- "sim" --> B{"Gravando ou carregando<br/>patch inteiro?"}
  B -- "sim" --> T
  B -- "não" --> P["ping = RQ1 00 00 00 00"]
  P --> R{"Respondeu em até 2 tentativas?"}
  R -- "sim" --> C{"Canal mudou?"}
  C -- "sim" --> L["relê o painel"] --> T
  C -- "não" --> T
  R -- "não" --> X["RECONECTANDO<br/>fecha e conecta de novo"]
  X --> Z{"Conectou?"}
  Z -- "sim" --> T
  Z -- "não" --> Y{"Já tentou 3 vezes?<br/>espera 0,8 s, 1,6 s, 2,4 s"}
  Y -- "não" --> X
  Y -- "sim" --> E["tela de erro<br/>Tentar de novo / Usar amp simulado"]
```

No nativo, cada escrita bulk tem prazo de 1 s; se falhar: `CLEAR_FEATURE(ENDPOINT_HALT)` nos dois endpoints
+ `setInterface` alt 1 → alt 0 e repete uma vez. O erro devolvido traz diagnóstico (tempo até a falha,
último dado recebido, se a thread de leitura está viva). No JS cada escrita também tem prazo (1,5 s) para
a fila não travar. Causa do travamento original: **desconhecida** (o BTS não manda keep-alive).
