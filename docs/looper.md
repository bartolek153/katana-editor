# Looper de camadas

Studio → seletor **Tomadas | Looper**. Funciona como um pedal de looper: a primeira camada define o loop,
as seguintes gravam uma volta cada, por cima. O loop toca no celular (fone/alto-falante) e a guitarra sai
no amp; a captura USB grava a guitarra e o app recorta cada volta numa camada alinhada.

Código: `app/src/looper/` (`model.ts`, `machine.ts`, `align.ts`, `useLooper.ts`), `app/src/screens/LooperView.tsx`,
`katana-player`: `LayerMixer.kt`, `LoopFiles.kt`, modo looper do `PlayerEngine`.
**Estado: compila e passa nos testes do PC; ainda não testado no celular.**

## 1. Conceitos

| Termo | Significado |
|---|---|
| `L` (length) | tamanho do loop em quadros de 48 kHz |
| volta (`pass`) | uma passagem ouvida do loop; contada pelo player (`looperInfo().pass`, `wrapNs`) |
| camada | WAV float 32 estéreo de exatamente `L` quadros, somado pelo `LayerMixer` |
| tomada crua | `rec_<n>.wav`: gravação contínua da captura enquanto há camada armada/gravando |
| armar | REC com o loop tocando: a camada grava a **volta seguinte** |
| Parar (punch) | a camada da volta atual termina ali; as armadas são canceladas |

Modos:

- **Compassos**: `L = floor(compassos × tempos × 48000 × 60 / BPM)`. Metrônomo opcional e contagem de 1
  compasso (o player começa na batida 1 do último compasso, `countInStart`, e o clique toca só na volta de
  contagem com `setClickPasses`).
- **Livre**: o 1º REC abre, o 2º REC fecha; `L` = tempo entre os dois (mínimo 0,5 s). O loop começa a tocar
  no tempo de quem fechou (`freeStartFrame`).

## 2. Máquina de estados

Os estados abaixo são derivados de `useLooper` (tamanho do loop, `firstFree`, agenda `Plan` e
`looperInfo().playing`); não há um enum único no código.

```mermaid
stateDiagram-v2
  [*] --> SemLoop

  state "Sem loop - L = 0" as SemLoop
  state "Contagem - 1 compasso" as Contagem
  state "Gravando a 1ª volta" as Primeira
  state "Livre aberto - gravando" as LivreAberto
  state "Tocando" as Tocando
  state "Camada armada" as Armada
  state "Gravando camada" as Gravando
  state "Gravando + próxima na fila" as ComFila
  state "Pausado" as Pausado

  SemLoop --> Contagem: REC, compassos com contagem
  SemLoop --> Primeira: REC, compassos sem contagem
  SemLoop --> LivreAberto: REC, modo livre
  Contagem --> Primeira: volta 1 começa
  LivreAberto --> Tocando: REC fecha, recorta a 1ª camada
  LivreAberto --> Pausado: Parar fecha sem tocar
  Primeira --> Tocando: fim da volta, camada entra no loop
  Primeira --> Tocando: Parar, camada termina ali
  Tocando --> Armada: REC
  Armada --> Gravando: próxima volta começa
  Armada --> Tocando: Parar cancela
  Gravando --> ComFila: REC
  ComFila --> Gravando: fim da volta, camada entra e a próxima começa
  Gravando --> Tocando: fim da volta, camada entra
  Gravando --> Tocando: Parar
  ComFila --> Tocando: Parar, a da fila é cancelada
  Tocando --> Pausado: Parar
  Pausado --> Tocando: Tocar
  Pausado --> Contagem: REC, compassos com contagem
  Pausado --> Gravando: REC, sem contagem
```

Notas:

- REC com uma camada já armada é ignorado (Parar cancela a armada).
- Se o loop parar sozinho (outro app pegou o áudio, segundo plano) com camada aberta, é tratado como Parar.
- Sair do Looper/Studio ou ir para segundo plano: Parar nas camadas abertas, recorta o que deu, fecha a
  tomada e descarrega o modo looper (`unload`). Um loop livre ainda aberto é descartado.

## 3. Agenda (`machine.ts`)

`Plan.pending` é a lista de camadas pendentes (`id`, `pass`, atraso na hora de armar, `endNs`, `punchNs`):

| Função | Efeito |
|---|---|
| `arm` | põe uma camada para a volta seguinte à atual (ou depois da última da fila) |
| `onPass(pass, wrapNs)` | ouviu a volta `pass` começar: as camadas de voltas anteriores ganham `endNs` |
| `punch(nowNs, pass)` | a camada da volta atual termina agora; as futuras são canceladas |
| `dueCuts(nowNs)` | camadas prontas para recortar: `nowNs ≥ endNs + atraso + 300 ms` (a captura ainda está chegando) |
| `lastCut` | depois deste recorte a tomada crua pode ser fechada |

Um temporizador de 40 ms no `useLooper` lê `looperInfo()`, chama `onPass`, dispara os recortes devidos (em
fila) e fecha a tomada quando não há mais nada pendente.

## 4. Alinhamento de uma volta (`align.ts`)

```mermaid
flowchart LR
  Log["ClockLog do player<br/>cada volta = um salto"] --> Fit["fitClock<br/>retas por trecho"]
  Fit --> Find["findPass<br/>trecho que começa perto do quadro 0<br/>perto do instante esperado"]
  Find --> Heard["passHeardMap<br/>posição p ouvida em h(p)"]
  Heard --> Map["takeMapFromHeard<br/>quadro da tomada =<br/>(h(p) + atraso + ajuste - início) × taxa"]
  Rc["recordingClock<br/>início, quadros, fim da tomada"] --> Map
  Map --> Cut["looperCut nativo<br/>LoopFiles.cut"]
  Cut --> Layer[("layer_id.wav<br/>L quadros")]
  Layer --> Mixer["looperAddLayer<br/>entra em rampa de onde o cursor estiver"]
```

- **Atraso** = o calibrado para a saída atual (`syncDelays`, o mesmo do "tocar junto"). A calibração só é
  feita na aba Tomadas (precisa de música).
- **Taxa da captura** medida pela própria tomada (`frames / (endNs − startNs)`): absorve a deriva de ~10 ppm
  entre o relógio do amp e o do celular. Quadros fracionários: interpolação de Hermite.
- **Emenda**: os últimos 5 ms viram, em rampa, o que tocava antes da volta (pré-rolagem), para não estalar.
  Parar no meio = rampa + silêncio a partir de `punchNs`.
- **Tomada crescendo**: com outra camada na fila a mesma tomada continua; o recorte lê o arquivo enquanto ele
  cresce usando `KatanaUsb.recordingClock()` (C `ac_engine_rec_clock`).
- Loop livre, 1ª camada: nada tocava no celular, então a posição `p` é simplesmente `t0 + p`.
- **Ajuste fino por camada** (ms): refaz o recorte a partir da tomada crua guardada; "Usar no fone" leva o
  valor para o atraso da saída (modo `ouvido`).

## 5. Mixer (`LayerMixer.kt`)

- N camadas float estéreo (WAV mapeado na memória), cada uma com ganho, somadas em loop `[0, L)` sem Sonic.
- Ganho efetivo: mudo = 0; com alguma camada em solo, só as em solo tocam (`effectiveGains`).
- Toda mudança de ganho (entrar, sair, mudo) é uma rampa de 10 ms; a lista de camadas é trocada inteira
  (o render nunca vê uma lista pela metade).
- O relógio é o mesmo do modo música: cada volta é registrada como salto, então o alinhamento reaproveita o
  `ClockLog`.

## 6. Persistência

```text
gravacoes/
└── loop_AAAAMMDD_HHMMSS/
    ├── session.json        ajustes, L, camadas, pilha do refazer, contadores
    ├── layer_<id>.wav      camada: float 32 estéreo, exatamente L quadros
    └── rec_<n>.wav         tomada crua (estéreo, sem rampa), guardada para refazer recortes
```

- Desfazer move a última camada para a pilha `redo`; uma camada nova esvazia o refazer.
- `filesToDelete` só apaga camadas/tomadas cruas que nenhuma camada restante (nem do refazer) usa.
- Gravações em `loop_*` não aparecem na lista de Tomadas. As funções de arquivo do `katana-player`
  (`looperReadText`, `looperWriteText`, `looperDelete`...) recusam caminhos fora de `gravacoes/loop_*`.
- Formato do `session.json`: ver [dados.md](dados.md#sessionjson-do-looper).

## 7. Exportação

`looperExport`: mistura as camadas com os ganhos efetivos, repete 1–16 vezes, normaliza se passar de 0 dBFS
(avisa quantos dB baixou), rampa de 30 ms no fim → WAV 16 bits ou M4A → Compartilhar / Salvar em Música.
Nome: `katana_loop_AAAA-MM-DD_HH-MM_x<repetições>`.

## 8. Testes

- `src/looper/looper.test.ts`: tamanho e contagem, ganhos/solo, desfazer/refazer, `session.json`, volta no
  relógio simulado com deriva e pausa, agenda.
- `LooperTest.kt` (JVM): soma, mudo, emenda sem clique, camada entrando no lugar certo, recorte com deriva e
  emenda, Parar, arquivo crescendo, exportação.
