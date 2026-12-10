# Plano: módulo de gravação (aba Gravar)

Objetivo: gravar o som que sai do Katana pelo USB enquanto toca junto com uma backing track, com
opção de filmar com a câmera do celular. Uso pessoal (app não vai para a Play Store).

## Decisões
- **Backing track sai no fone Bluetooth** (ou alto-falante do celular); a **guitarra sai no alto-falante
  do amp**. Não dá para ouvir a guitarra pelo fone Bluetooth (atraso de ~150–300 ms).
- O áudio USB do amp só precisa **capturar** (não tocar nada pelo amp).
- A gravação é desalinhada da música pelo atraso do fone; o app compensa:
  - atraso informado pelo Android (`AudioTrack.getTimestamp`, costuma incluir o do Bluetooth);
  - calibração opcional: tocar junto com um clique e medir o atraso (mediana).
- Celular do usuário: Galaxy A55, **uma única porta USB-C** (fica com o amp). Consequências:
  - `adb` precisa ser pelo Wi-Fi durante os testes (`adb tcpip 5555` com cabo, depois `adb connect IP:5555`);
  - o celular não carrega enquanto o amp está ligado nele (sessões longas gastam bateria).

## O que o áudio USB do Katana é (já sabido, ver CLAUDE.md)
- Interfaces 1 (playback, iso OUT `0x0D`) e 2 (captura, iso IN `0x8E`), alt 1, **classe FF**: o Android
  não oferece como placa de som. A API USB Java/Kotlin não faz transferência isócrona → precisa de
  **NDK + libusb** usando o fd do `UsbManager` (`libusb_wrap_sys_device`).
- Captura: 4 canais, float32, 48 kHz. Canais 1/2 = som processado estéreo; 3/4 = guitarra seca (mono duplicado, ~18 dB abaixo).
- MIDI (interface 3) e áudio (interfaces 1/2) dividem a mesma conexão USB → o mesmo módulo nativo
  (ou o mesmo fd) cuida dos dois.

## Resultados (07/12)
- **Etapa 0**: o Android NÃO oferece o amp como áudio (só o microfone interno nas entradas). O kernel do A55
  tem `snd-usb-audio` e ele se prende às interfaces 1/2 (e à 3 até o app tomá-la); quando o app toma a 3,
  a placa ALSA some, mas o driver continua preso às 1/2.
- **Etapa 1**: interfaces 1/2 tomadas com `claimInterface(force=true)` (solta o snd-usb-audio). Endpoints iso
  `0x0D`/`0x8E`, 132 bytes, intervalo 1 (a cada microframe, 8000/s).
- **Etapa 2: PASSOU.** libusb 1.0.30 (`modules/katana-usb/android/src/main/cpp/`) com o fd do Kotlin
  (`libusb_wrap_sys_device`, sem descoberta). Armadilha: NÃO usar o auto-detach da libusb (o DISCONNECT_CLAIM
  dela exclui o driver "usbfs" → EBUSY se o Kotlin já tomou). 10 s: 480 002 quadros (48 024 Hz), 80 000
  pacotes de 96–112 bytes (6–7 quadros), 0 erros, float32 × 4 canais confirmado, 1≠2 (estéreo), 3=4 (seco
  ~9 dB abaixo no pico), sem buracos nem saltos (`tools/analisa_captura.py`). MIDI funcionando ao mesmo tempo.
  Arquivos em `local/audio_teste/android/`. Aba Studio provisória: `src/screens/StudioTestTab.tsx`.
- `adb` pelo Wi-Fi cai quando a tela apaga (economia do Wi-Fi): manter a tela ligada ou usar o cabo para `pull`.
- **Etapa 3: PASSOU (captura).** 10 min com o editor em uso: 28 800 137 quadros em 599,997 s (48 000,5 Hz),
  4 800 000 pacotes, 0 erros, sem buracos nem saltos. MIDI sem nenhuma falha durante a gravação.
  **Usuário ouviu os WAV: áudio muito bom.** Bateria/CPU não medidos (o item 1 mostra CPU e bateria na aba Studio). Uma falha de MIDI às 08:24 (antes da gravação) foi com o celular recém-voltado do
  cabo do PC para o amp: escrita −1 em 0 ms, destravar todo −1 (fd morto), último dado 7 min antes →
  conexão velha de um amp que foi desconectado (o DETACHED provavelmente não chegou com o app em 2º plano);
  o vigia reconectou sozinho. Não parece ser o travamento antigo (aquele não voltava reabrindo).

## Construção, item 1: captura de verdade (07/12, testada no celular: OK)
Branch `feature/gravacao`. Precisa de APK novo (`npx expo run:android` ou EAS); nenhuma dependência nova.
- **C** (`modules/katana-usb/android/src/main/cpp/`): `audio_core.c/h` = núcleo sem libusb/JNI (anel SPSC
  lock-free de 4 MiB ≈ 5,4 s, medidor, WAV, reparo), testado no PC: `npm run test:native` (gcc/clang com
  ASan/UBSan; também passou no TSan; `KATANA_RAW=captura.raw` confere que o WAV de 4 canais sai byte a byte
  igual a uma captura real). `katana_audio.c` = JNI + libusb: thread USB (8 × 32 pacotes em voo, como na
  etapa 2; prioridade −16 se o sistema deixar) só copia os quadros para o anel; thread de escrita mede o
  nível e grava. Sem alocação nem IO no callback.
- **Captura contínua** enquanto a aba Studio está aberta; gravar só liga/desliga a escrita → sem cortes.
  Começa no próximo bloco depois do toque; ao parar escreve o que já chegou + a rampa. Rampa de 3 ms na
  entrada e na saída (contra estalo; `fadeMs: 0` desliga). Sair da aba gravando: a gravação continua.
- **Formato: WAV float 32 bits, 48 kHz** (exatamente as amostras do amp: sem conversão, sem clip, sem
  dither; 24 bits fica para a exportação). Layouts: `stereo` (1/2), **`stereo+dry` (padrão)** = estéreo +
  `<nome>_seco.wav` mono (canal 3; o 4 é cópia) para re-amp/edição, `quad` = os 4 canais crus (diagnóstico).
  ≈ 23 MB/min estéreo, 35 MB/min com seco, 46 MB/min 4 canais. Limite do WAV (4 GB): ~3 h estéreo → para
  sozinho com motivo `limit`.
- **Recuperável**: cabeçalho reescrito a cada 1 s gravado (escrita direta no fd, sem buffer do stdio: o que
  foi escrito sobrevive à morte do app); `listRecordings` repara os WAV com cabeçalho velho (corta o quadro
  incompleto). Amp desconectado / erro de escrita → fecha o WAV válido (motivo `device`/`io`).
- **Kotlin** `AudioCapture.kt`: toma a interface 2 à força e chama o C; arquivos em
  `Android/data/com.katanaeditor.app/files/gravacoes/take_AAAAMMDD_HHMMSS[_seco].wav`; tela ligada durante a
  gravação (FLAG_KEEP_SCREEN_ON, sem dependência nova); `closeInternal` do MIDI desliga a captura antes de
  fechar o fd. Eventos: `onAudioLevel` (50 ms: pico/RMS dBFS por canal, tempo, pacotes/erros/perdidos, fila;
  a cada 1 s CPU do processo e das 2 threads de áudio, taxa medida, bateria % e mA) e `onAudioStatus`.
- **JS**: API em `modules/katana-usb/index.ts`; `src/audio/meter.ts` (testado) e `useRecorder.ts`;
  `StudioTestTab.tsx` = Gravar/Parar, formato, medidor dos 4 canais, contadores, CPU/bateria, lista dos WAV.
- `tools/analisa_captura.py` agora lê também os WAV do app (1/2/4 canais) e avisa cabeçalho desatualizado.

### Teste de uma versão paralela (07/12 12:45–13:03; código em `git stash` "captura de verdade (versão master…)")
Sem saber desta branch, a captura foi refeita na master com a mesma arquitetura (thread USB → fila de 4 MiB →
thread de escrita, WAV float 32 processado + `_seco`) e testada no amp; depois foi descartada em favor desta.
O que vale para qualquer versão:
- **O motor dá conta:** 6 min 14 s com 1 pacote com erro em 3 milhões, 0 estouros da fila, 48 kHz exatos
  (8000 pacotes/s = 48 000 quadros/s), sem buracos nem saltos (`local/audio_teste/android/tomadas/`).
- **Quedas do USB = cabo/conector:** com o cabo USB-C num sentido o amp caiu 4 vezes em 4 min
  (`usbDeviceRemoved` + volta em 0,5 s com novo endereço, sem evento na porta do celular; status 5 = NO_DEVICE).
  **Invertendo o conector**, 6 min sem nenhuma queda. Uma queda derruba MIDI (bulkTransfer −1, fd morto) e áudio
  juntos; os pacotes perdidos são só os ~10 ms do instante.
- `adb` pelo Wi-Fi: o celular troca entre várias redes salvas da casa e muda de IP (ex.: `.125` → `.171`);
  refazer `adb connect` com o IP novo.

### Teste desta versão no celular (07/12 13:27, APK com todas as branches juntas)
- Funciona: tomada de 87,3 s íntegra (`local/audio_teste/android/gravacoes/`), WAV válido, sem buracos/saltos,
  `lostFrames=0`; terminou com `reason=device` por **queda do USB** (72 pacotes com erro = só o instante).
- As quedas voltaram (13:28:49 e 13:29:26, mesma assinatura: some e volta em 0,5 s). O Android não registra
  causa (sem acesso ao log do kernel sem root); descartado: controle térmico (SIOP limita o brilho a cada 10 s,
  coincidência), troca de rede, atividade do app. Causa em aberto: cabo/conector, reset do USB do amp ou
  interferência. Próximo passo: mesmo cabo no PC Linux com `dmesg -w` durante uma captura longa.
- **13:31: item 1 PASSOU.** Tomada de 5 min 40 s (340,3 s) parada pelo usuário: `reason=user`, `lostFrames=0`,
  `pktErrors=0`, sem buracos/saltos, picos −6 dBFS (processado) / −18 dBFS (seco). Sem queda do USB.

### Teste no celular (item 1)
1. Instalar o APK novo; `adb` pelo Wi-Fi (`adb tcpip 5555` com cabo, depois `adb connect IP:5555`).
2. Ligar o amp, abrir a aba Studio: "Captura ligada · ~48000 Hz", medidor mexe ao tocar (3/4 = seco).
3. Gravar 10 s (Estéreo + seco), parar; gravar de novo; trocar de canal/mexer nos knobs gravando; ir para
   Pedais gravando e voltar. Conferir "Captura sem perdas" e CPU/bateria.
4. Testes de erro: tirar o cabo gravando (o WAV deve ficar válido, motivo "amp desconectado").
5. Puxar e analisar:
   `adb pull /sdcard/Android/data/com.katanaeditor.app/files/gravacoes/ local/audio_teste/android/`
   `python3 tools/analisa_captura.py local/audio_teste/android/gravacoes/take_XXXX.wav` (e o `_seco.wav`).
6. Longo: 30 min com "Estéreo + seco" para medir bateria/CPU (anotar % no começo e no fim).

## Validação antes de construir (em ordem; cada etapa descarta um risco)

### Etapa 0 — o que o Android vê (sem código, ~5 min)
Amp ligado no celular, `adb` pelo Wi-Fi.
```
adb shell cat /proc/asound/cards      # o kernel criou placa de som para o KATANA3?
adb shell dumpsys usb                 # interfaces/endpoints que o Android vê
adb shell dumpsys audio | grep -i usb # o Android oferece o amp como dispositivo de áudio?
```
- Se o Android oferecer o amp como áudio USB (improvável): gravação pela API normal (`AudioRecord`), sem NDK.
- Senão: seguir para a etapa 1.

### Etapa 1 — tomar as interfaces de áudio (Kotlin, 1 compilação)
Função de diagnóstico no módulo `katana-usb`: listar interfaces 1/2 com todos os alt settings,
endpoints (endereço, tipo, `maxPacketSize`, intervalo) e tentar `claimInterface` (force) em 1 e 2.
- **Passa se:** as duas interfaces podem ser tomadas, e os endpoints `0x0D`/`0x8E` (iso) aparecem no alt 1.

### Etapa 2 — prova de conceito da captura (C + libusb, a etapa decisiva)
Função de teste `recordTest(segundos)`: libusb com o fd do app, interface 2 alt 1, transferências
isócronas em `0x8E` (várias em voo), grava os bytes crus num arquivo do app. Sem tela.
Puxar com `adb pull` e analisar no computador (script Python):
- **Taxa:** 10 s → ~480 000 quadros (4 canais × float32). Faltando = pacotes perdidos.
- **Cortes:** tocar uma nota longa; procurar buracos/descontinuidades.
- **Comparação:** a mesma coisa gravada no Linux (`arecord -D hw:N,0 -f FLOAT_LE -c 4 -r 48000`):
  canais 1/2 processados, 3/4 secos, mesmos níveis.
- **Passa se:** taxa correta, nenhum corte audível ou detectável, sinal igual ao do Linux.

### Etapa 3 — estabilidade (10 min)
Gravar 10 minutos com o editor em uso (mexer em knobs, trocar canal durante a gravação).
- MIDI e áudio juntos não podem travar um ao outro.
- Ver se o travamento do MIDI já observado (bulk OUT devolve −1 depois de um tempo) tem relação
  com o tempo de uso / com o áudio.
- Medir consumo de bateria e CPU.
- **Passa se:** 10 min sem perda de amostras e com o editor respondendo o tempo todo.

## Depois da validação (construção)
1. ~~Módulo nativo de captura de verdade~~ (feito e testado no celular 07/12, ver acima).
   Pendente: gravar com o app em segundo plano/tela apagada precisaria de foreground service.
2. Tocar a backing track (fone Bluetooth) e gravar junto, com compensação de atraso + calibração.
   **07/12: player (`katana-player`, Studio → Música) testado no celular:** importar MP3 da pasta Download
   (83,4 s decodificados para 48 kHz em 4,2 s, 0 amostras cortadas), tocar no alto-falante (AudioTrack informa
   240 ms) e no **fone Bluetooth OK** (HAL do A2DP informa atraso de 150 ms). Falta: gravar junto e compensar.
   **07/12 (tarde): tocar junto implementado** (commits 7a5a0d1, ad80acc): captura marca o instante de cada quadro
   (startNs/endNs da tomada), `takeSync.ts` (mapa tomada → música, ataques, calibração), `usePlayAlong` (Gravar solta a
   música, `.sync.json` gravado pelo nativo, botão Mixar → `_mix.wav`), calibração "fone no captador" (só aparelhos) e
   "tocando". Teste 1: calibração tocando variou 56–157 ms entre rodadas (reação humana) → criado o modo captador
   (**ainda não testado**). O `.sync.json` falhou no 1º teste (permissão do expo-file-system; corrigido, falta testar).
   Tomada `local/audio_teste/android/tocar_junto/take_20261207_142148*` + mixes feitos no PC com a música entrando em
   250–650 ms (usuário: 250 ms "quase perfeito, porém com atraso"; falta dizer qual soa no tempo).
   Próximo: testar calibração no captador, gravar tomada, Mixar no app e comparar.
3. Importar backing track (ver "Backing track do YouTube" abaixo); decodificar e converter para
   48 kHz com `MediaExtractor` + `MediaCodec`.
4. Câmera: **feito em 08/12 (branch `feature/camera`, falta testar no celular; ver CLAUDE.md → Studio → Vídeo)** com
   expo-camera (CameraX) gravando vídeo + microfone; alinhamento pelo relógio comum (eventos de progresso × `startNs`)
   refinado pela correlação dos ataques do microfone com a tomada; MP4 final com MediaExtractor + MediaMuxer (vídeo
   copiado, sem recodificar; áudio da tomada/mix em AAC) — não precisou do Media3 Transformer. Manter a tela ligada.
5. Aba Gravar (protótipo já aprovado): contagem, forma de onda, medidor, tomadas, apagar com
   Desfazer, **"Usar este timbre"** (guarda a leitura do patch temporário com a tomada; só leitura),
   exportar WAV/MP3/vídeo.

## Backing track do YouTube (a decidir)
Baixar do YouTube vai contra os termos de uso do YouTube, mesmo para uso pessoal; a decisão é do
usuário. Opções:
- **A. App pronto + "Compartilhar"** (menos trabalho): baixar com um app que usa yt-dlp (ex.: Seal,
  NewPipe) e compartilhar o arquivo com o Katana Editor. Nosso app só precisa importar arquivos.
- **B. yt-dlp dentro do app** (`youtubedl-android`, embute Python + yt-dlp): colar o link e baixar.
  APK bem maior, e o yt-dlp precisa de atualização frequente (quebra quando o YouTube muda).
- **C. Computador baixa, celular recebe:** yt-dlp no PC e envia pelo `adb push` ou pasta compartilhada.

## Riscos em aberto
- Isócrono via libusb no kernel do A55 (etapa 2 responde).
- Travamento do MIDI após um tempo de uso (ainda sem causa; etapa 3 ajuda).
- Bateria: o celular não carrega com o amp ligado.
