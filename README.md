# Katana Editor

App Android para editar o amplificador **BOSS Katana-50 Gen 3** pelo cabo USB, sem o BOSS Tone Studio, e
gravar o som que o amp manda pelo mesmo cabo. Inclui player de backing track com tocar junto, looper de
camadas, afinador e uma rotina de estudo.

> **Projeto pessoal e experimental.** Não é afiliado, patrocinado nem aprovado pela BOSS ou pela Roland
> Corporation. "BOSS", "Katana" e "BOSS Tone Studio" são marcas dos seus donos. O protocolo foi descoberto
> por engenharia reversa para uso próprio; use por sua conta e risco (o app escreve na memória do amp).

## Recursos

- **Editor**: pedalboard na ordem da chain do amp, liga/desliga e tipo de cada efeito nas três cores,
  todos os parâmetros de BOOSTER, MOD, FX, DELAY, REVERB, PEDAL FX e AMP; EQ 1/2 (paramétrico e GE-10), NS,
  SOLO, CONTOUR, SEND/RETURN; troca de canal, Salvar no canal e Reverter; acompanha o painel físico em tempo real.
- **Presets** no celular (patch inteiro), cópia dos canais do amp, gravar preset num canal.
- **Configurações globais** do amp (LINE OUT, GLOBAL EQ, USB, POWER AMP IN, MIDI) e **backup** completo
  (4 canais + configurações) em arquivo.
- **Gravação pelo USB**: 48 kHz float 32, som processado estéreo + guitarra seca, sem perdas.
- **Tocar junto**: backing track no fone Bluetooth, gravação alinhada por relógio comum + calibração do atraso,
  mix com a música (inclusive com velocidade/tom alterados), exportação WAV/M4A/MP4, vídeo da câmera alinhado.
- **Estudo**: loop A–B, velocidade 50–150 %, tom ±6, clique, BPM automático, cortar um trecho da música,
  treino de velocidade, timbre por música.
- **Looper** de camadas como um pedal (compassos com metrônomo ou livre), com desfazer/refazer e exportação.
- **Afinador** em C sobre a guitarra seca.
- **Rotina de estudo** diária (experimental): ciclo de técnica, harmonia e vocabulário, com dia opcional de
  pentatônica e modos gregos.
- Tela em paisagem nos dois sentidos (gira 180°).

## Status

| | |
|---|---|
| Plataforma | **só Android** (o amp é USB classe `FF`; o app usa módulos nativos Kotlin/C). iPhone não é suportado. |
| Amp | **só o Katana-50 Gen 3** foi testado (firmware 1.07). Outros modelos Gen 3 provavelmente falam o mesmo protocolo, mas o app mostra só os 4 canais do 50. |
| Maturidade | experimental, uso pessoal, fora de loja. Edição, captura, player, exportação e afinador foram testados no aparelho; gravar no canal, presets, backup, vídeo, looper e rotina ainda não. Ver [docs/testes.md](docs/testes.md#3-status-no-aparelho). |
| Sem o amp | a interface roda com um **amp simulado** (também no Expo Go). |

## Compilar e instalar

Requisitos: Node 24, JDK 21, Android SDK com NDK e CMake, `adb`.

```sh
cd app
npm install
npx expo prebuild -p android         # gera app/android (pasta gerada, fora do git)
cd android
./gradlew assembleRelease
adb install -r app/build/outputs/apk/release/app-release.apk
```

Testes: `npm test`, `npm run typecheck`, `npm run test:native`, `npm run test:tuner` e
`./gradlew :katana-player:testDebugUnitTest` (em `app/android`). Detalhes em [docs/testes.md](docs/testes.md).

Uso: ligue o amp no celular com um cabo USB-C (OTG), aceite a permissão USB e abra o app. Para a música de
fundo use um fone Bluetooth (a porta USB fica com o amp).

## Estrutura

```text
.
├── app/                         app Expo / React Native (TypeScript)
│   ├── App.tsx                  escolhe USB ou amp simulado
│   ├── src/
│   │   ├── protocol/            SysEx Roland, USB-MIDI, mapa de parâmetros
│   │   ├── transport/           UsbTransport e MockTransport
│   │   ├── amp/                 cliente do amp, estado, patch, gravar, presets, SYSTEM, backup
│   │   ├── audio/               gravação e medidor
│   │   ├── player/              backing track, relógio comum, tocar junto, mix, treino
│   │   ├── video/               vídeo da câmera e alinhamento
│   │   ├── looper/              looper de camadas
│   │   ├── tuner/               notas e afinações
│   │   ├── routine/             rotina de estudo
│   │   ├── prefs/               preferências
│   │   ├── screens/             telas
│   │   ├── ui/                  componentes (knob, sliders, afinador, transições)
│   │   └── data/                dados gerados do BTS (ui.json, system.json, patch_blocks.json, ícones)
│   ├── modules/
│   │   ├── katana-usb/          Kotlin + C/JNI + libusb: MIDI, captura de áudio, arquivos das tomadas
│   │   └── katana-player/       Kotlin: decodificação, player, Sonic, mix, BPM, vídeo, looper, exportação
│   ├── native/tuner/            afinador em C (YIN) + testes
│   └── plugins/                 config plugins do Expo (filtro USB, Compartilhar, paisagem nos dois sentidos)
├── backend/                     API e worker em Go (Lambda), katana-cli, contrato OpenAPI
├── landing/                     página de apresentação do app (index.html + imagens)
├── tools/                       ferramentas Python da engenharia reversa e geradores (abaixo)
├── data/                        dados derivados do BTS (katana_map.json, katana_ui.json) e pedais.json
├── assets/                      ícones dos pedais (desenhos próprios) e do app
├── docs/                        documentação de engenharia
│   ├── planos/                  PLANO_BACKEND.md, PLANO_GRAVACAO.md
│   ├── capturas/                capturas usbmon e notificações do amp usadas na engenharia reversa
│   └── aws/                     políticas IAM e ciclo de vida do S3
├── local/                       fora do git: material do BTS, gravações de teste, arquivos pessoais
└── CLAUDE.md                    diário técnico do projeto
```

## Ferramentas da engenharia reversa (Python, Linux)

Sem dependências externas; falam com o amp pelo raw MIDI do ALSA (`/dev/snd/midiC*D0`, porta `KATANA3 MIDI 1`).

| Ferramenta | Para quê |
|---|---|
| `tools/katana.py` | cliente de linha de comando: `info`, `read ADDR N`, `listen` (modo editor + notificações), `write` (só endereços do mapa), `patch N`, `fx ...` |
| `tools/katana_gui.py` | GUI Tkinter de teste: painel, todos os parâmetros dos efeitos, chain |
| `tools/katana_probe.py` | sonda de Model ID por RQ1 (só leitura) — usada para descobrir `01 05 07` |
| `tools/usbmon_sysex.py` | extrai SysEx de uma captura `usbmon` (pcap), detecta o empacotamento USB-MIDI |
| `tools/gen_map.py` | gera `data/katana_map.json` (todos os parâmetros) do `address_map.js` do BTS |
| `tools/gen_ui.py` | gera `data/katana_ui.json` (modelo de edição: controles, rótulos, páginas, chain) do BTS |
| `tools/gen_system.py` | gera `app/src/data/system.json` (configurações globais) |
| `tools/gen_app_data.py` | copia/gera os dados do app em `app/src/data/` |
| `tools/gen_icons.py` | desenha os ícones SVG dos 67 tipos de efeito (`assets/icones/`) |
| `tools/gen_app_icon.py` | gera os ícones do app |
| `tools/analisa_captura.py` | confere capturas/WAV do app: taxa, buracos, saltos, níveis por canal |

Os scripts `gen_*` leem a interface HTML/JS embutida no instalador do BOSS Tone Studio, extraída localmente
para `local/bts_extract/`. Esse material é da BOSS/Roland e **não está no repositório** (`.gitignore`).

## Backend (em construção)

API em Go na AWS (Lambda + Function URL, DynamoDB, S3, Cognito) para presets na nuvem, tomadas, posts no Instagram e
reporte de bugs; infraestrutura configurada à mão (guia e políticas IAM em `docs/`), CI/CD no GitHub Actions com OIDC (sem chaves no repo) e a
landing publicada no GitHub Pages. Plano em [`docs/planos/PLANO_BACKEND.md`](docs/planos/PLANO_BACKEND.md); como pôr no ar em
[docs/backend-deploy.md](docs/backend-deploy.md).

## Documentação

- [docs/README.md](docs/README.md) — índice
- [Arquitetura](docs/arquitetura.md) · [Protocolo](docs/protocolo.md) · [Áudio](docs/audio.md) ·
  [Looper](docs/looper.md) · [Dados](docs/dados.md) · [Arquivos no Android](docs/arquivos-android.md) ·
  [Telas](docs/telas.md) · [Testes e status](docs/testes.md)
