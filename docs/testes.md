# Testes, compilação e status

## 1. Testes automáticos (no PC)

Todos os comandos a partir de `app/`.

| Comando | O que roda | Requisitos |
|---|---|---|
| `npm test` | testes TypeScript com `node:test` via `tsx` (`src/**/*.test.ts`) | Node 24 |
| `npm run typecheck` (= `npx tsc --noEmit`) | checagem de tipos | Node 24 |
| `npm run test:native` | núcleo da captura em C (`audio_core.c`) com AddressSanitizer + UBSan | gcc ou clang |
| `npm run test:tuner` (= `make -C native/tuner test`) | afinador em C com 90 notas sintéticas | gcc, make |
| `cd android && ./gradlew :katana-player:testDebugUnitTest` | testes JVM do katana-player | JDK, Android SDK, pasta `android/` gerada |

Variações úteis:

- `KATANA_RAW=captura.raw npm run test:native`: confere que o WAV de 4 canais sai byte a byte igual a uma
  captura real.
- `make -C native/tuner tuner_wav` e `native/tuner/build/tuner_wav arquivo.wav [-v] [--fmin 65.4]`: roda o
  afinador sobre uma gravação.
- `TEMPO_WAV=arquivo.wav ./gradlew :katana-player:testDebugUnitTest`: o `TempoTest` analisa um arquivo real.

### 1.1 O que cada suíte cobre

| Arquivo | Cobre |
|---|---|
| `src/protocol/protocol.test.ts` | checksum, RQ1/DT1, empacotamento USB-MIDI, conferidos com bytes da captura do BTS |
| `src/amp/client.test.ts` | cliente + amp simulado (conecta, lê, escreve, troca de patch); escrita USB travada não para a fila; `ping` detecta amp mudo |
| `src/amp/save.test.ts` | sequência do PATCH_WRITE + EXPORT com o amp simulado, prazos, conferência |
| `src/amp/patch.test.ts` | 86 blocos / 2649 bytes, ler-mudar-carregar um preset, biblioteca estragada |
| `src/amp/presets.test.ts` | parser tolerante, apagar e desfazer, filtros |
| `src/amp/backup.test.ts` | backup e restauração com o amp simulado |
| `src/amp/system.test.ts`, `eqModel.test.ts` | modelo da região SYSTEM e do EQ |
| `src/audio/meter.test.ts` | medidor |
| `src/player/player.test.ts` | biblioteca de músicas, calibração (mediana, pareamento), relógio comum (interpolação, velocidade, pausa, loop), corte de música (`trimmedSong`) |
| `src/player/takeSync.test.ts` | `takeMap`, ataques, calibração |
| `src/player/trainer.test.ts` | treino de velocidade |
| `src/looper/looper.test.ts` | tamanho/contagem, ganhos, desfazer, `session.json`, volta no relógio com deriva/pausa, agenda |
| `src/video/videoSync.test.ts` | janela de busca e escolha do alinhamento do vídeo |
| `src/routine/model.test.ts` | ciclo dos dias, escalas, modos e pentatônicas, campo harmônico, tríades, regiões CAGED, parser |
| `src/tuner/notes.test.ts` | notas, afinações, corda mais próxima |
| `modules/katana-usb/.../cpp/test/test_audio_core.c` | anel SPSC, WAV, reparo, relógio, gravação |
| `native/tuner/test_tuner.c` | afinador: cordas soltas, casas, Drop D/C, A4 430–450, fundamental fraca, inarmonicidade, zumbido, silêncio |
| `DspTest.kt` | resampler, WAV, Sonic (velocidade sem mudar tom e vice-versa), contabilidade de tempo |
| `MusicRenderTest.kt` | mix com Sonic: cliques a < 2 ms do lugar com 0,8/1,25× e ±3 semitons |
| `TempoTest.kt` | BPM sintético 76–142 (< 0,05 BPM, fase < 7 ms) |
| `VideoSyncTest.kt` | alinhamento do vídeo pelo som (sala simulada) |
| `LooperTest.kt` | mixer de camadas, recorte, emenda, Parar, arquivo crescendo, exportação |

Antes de dar uma mudança por pronta: `npm test` e `npm run typecheck`; se mexeu no nativo, a suíte
correspondente.

## 2. Compilar e instalar

A pasta `app/android/` é **gerada** pelo Expo (Continuous Native Generation) e está no `.gitignore`.
Configuração nativa fica em `app.json` e nos *config plugins* (`app/plugins/withKatanaUsb.js`,
`withKatanaPlayer.js`, `withSensorLandscape.js`).

Requisitos: Node 24, JDK 21, Android SDK com NDK e CMake (o `katana-usb` compila libusb e o afinador em C).

```sh
cd app
npm install
npx expo prebuild -p android        # gera/atualiza app/android (rodar de novo se mudar app.json, plugins ou ícones)
cd android
./gradlew assembleRelease           # APK em app/android/app/build/outputs/apk/release/app-release.apk
adb install -r app/build/outputs/apk/release/app-release.apk
```

- O release é assinado com a chave de debug (`signingConfig signingConfigs.debug`): serve para uso pessoal,
  não para loja.
- Alternativa de desenvolvimento: `npx expo run:android` (development build) e `npx expo start`.
- No **Expo Go** a interface abre com o amp simulado (sem módulos nativos: sem USB, captura, player).
- O celular tem uma porta USB-C só: com o amp ligado, use `adb` pelo Wi-Fi
  (`adb tcpip 5555` com o cabo, depois `adb connect <ip-do-celular>:5555`). O Wi-Fi do adb cai quando a tela apaga.
- Dados gerados do BTS: `python3 tools/gen_app_data.py` (raiz) atualiza `app/src/data/` se `data/katana_ui.json`,
  `data/pedais.json` ou os ícones mudarem; `python3 tools/gen_system.py` para `system.json`; `python3 tools/gen_app_icon.py`
  para os ícones do app (exigem `prebuild` + nova compilação).

## 3. Status no aparelho

Testado com o Katana-50 Gen 3 e um celular Android (Galaxy A55) até 08/12/2026.

### Testado e funcionando

| Recurso | Observação |
|---|---|
| Conexão USB, leitura do painel, notificações | desde 06/12 |
| Escrita de parâmetros (DT1) e abas Pedais / EQ e mais | som muda, releitura confere |
| Vigia e reconexão | reconectou sozinho depois de uma conexão velha |
| Captura de áudio (libusb isócrono) | 10 min sem perdas com o editor em uso; tomada de 5 min 40 s com 0 erros |
| Player: importar, decodificar, tocar no alto-falante e no fone Bluetooth | 83 s de MP3 decodificados em 4,2 s |
| Exportar mix + AAC | 86 s → mix 0,5 s + AAC 2 s |
| Afinador | com a guitarra: OK |

### Ainda não testado no aparelho

| Recurso | Risco / o que conferir |
|---|---|
| **Salvar no canal** (PATCH_WRITE + EXPORT) | sobrescreve canal gravado; conferir resposta do amp e o canal depois. Pode ser desligado com `PATCH_WRITE_ENABLED` |
| Reverter (PATCH_SELECT do próprio canal) | se o amp realmente descarta as edições |
| Presets (tocar, guardar, gravar em canal) | — |
| Configurações SYSTEM (escrita) e Backup/restauração | restauração usa PATCH_WRITE |
| Calibração no modo captador | o modo "tocar" variou 56–157 ms entre rodadas |
| Mix com velocidade/tom (Sonic) | tempo de processamento no celular (estimado 20–50× o tempo real) |
| Ajuste fino "Usar no fone" | muda a calibração salva |
| Vídeo da câmera | permissões, prévia, alinhamento pelo som × relógio, montagem do MP4, vídeos longos, trocar de aba gravando |
| Estudo (BPM, cortar trecho, treino de velocidade, timbre da música) | — |
| Paisagem nos dois sentidos (`sensorLandscape`) | girar 180° com a câmera do outro lado |
| Looper | alinhamento das voltas, emenda, desempenho do recorte enquanto a tomada cresce |
| Rotina de estudo (inclusive o dia D: pentatônica e modos) | — |

### Problemas conhecidos

- **Travamento do bulk OUT** (escrita devolve −1 depois de um tempo): causa desconhecida; há defesas
  (destravar endpoints, vigia, reconexão).
- **Quedas do USB**: o amp some e volta em ~0,5 s; relacionado ao cabo/conector (invertendo o conector parou
  num teste). Uma queda derruba MIDI e áudio juntos; a gravação fecha um WAV válido com motivo `device`.
- Gravar com o app em segundo plano / tela apagada precisaria de *foreground service* (não implementado; a
  tela fica ligada durante a gravação).
- O celular não carrega com o amp ligado na única porta USB-C.
