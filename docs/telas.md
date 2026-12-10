# Telas e navegação

O app tem uma tela só (`App.tsx` → `PedalsScreen`), em **paisagem nos dois sentidos** (`sensorLandscape`, pelo
plugin `plugins/withSensorLandscape.js`: dá para girar 180° e deixar a câmera de qualquer lado), com uma barra no topo e cinco abas.
Não usa Expo Router: as abas são estado local (`Tab` em `src/screens/PedalsScreen.tsx`) e as janelas são
`Modal`s. Transições curtas (~0,2 s, Reanimated 4) que somem com "reduzir movimento".

## 1. Mapa

```mermaid
flowchart TD
  Start(["Abrir o app"]) --> Q{"Módulo USB e amp ligado?"}
  Q -- "sim" --> USB["modo USB"]
  Q -- "não" --> Sim["modo SIMULADO<br/>MockTransport"]
  USB --> Con{"Conectou?"}
  Con -- "não" --> Err["Tela de erro<br/>Tentar de novo / Usar amp simulado"]
  Err --> Q
  Con -- "sim" --> Main
  Sim --> Main

  subgraph Main["PedalsScreen"]
    Top["Barra do topo<br/>canal + bolinha de alterado, engrenagem, afinador,<br/>indicador USB / RECONECTANDO / DESCONECTADO, Reverter, Salvar (disquete)"]
    Top --> Tabs{"Abas"}
    Tabs --> Pedais["Pedais"]
    Tabs --> Mais["EQ e mais"]
    Tabs --> Presets["Presets"]
    Tabs --> Studio["Studio"]
    Tabs --> Rotina["Rotina de estudo<br/>experimental"]
  end

  Top -- "canal" --> Canal["Menu de canal<br/>PANEL, A: CH1, A: CH2, B: CH1, B: CH2"]
  Top -- "Salvar" --> Salvar{"Canal atual é PANEL?"}
  Salvar -- "não" --> Conf["Gravar no canal X?"]
  Salvar -- "sim" --> Picker["ChannelPicker<br/>escolher canal"] --> Conf
  Top -- "Reverter" --> Rev["Descartar alterações?<br/>PATCH_SELECT do próprio canal"]
  Top -- "engrenagem" --> Settings
  Top -- "diapasão" --> Afinador["Janela Afinador"]

  Pedais -- "tocar no ícone" --> Knobs["Painel de knobs do bloco"]
  Pedais -- "tocar no pedal já selecionado" --> Tipo["Seletor de tipo<br/>fundo com blur"]
  Pedais -- "botão do pedal" --> OnOff["liga / desliga"]

  Presets -- "segurar" --> Ren["Renomear / Apagar com Desfazer"]
  Presets -- "Gravar em canal" --> Picker

  Studio --> Modo{"Tomadas | Estudo | Looper"}
  Modo --> Tomadas["Tomadas<br/>faixa da música, formas de onda,<br/>transporte, Tomadas | Músicas"]
  Modo --> Estudo["Estudo<br/>A–B, velocidade, tom, BPM/clique,<br/>treino, cortar, timbre; lista de músicas"]
  Modo --> Looper["Looper<br/>camadas, REC / Parar"]
  Tomadas -- "atraso do fone" --> Cal["Janela Fone e atraso<br/>calibração (sem música)"]
  Tomadas -- "Vídeo / prévia" --> Vid["Janela Vídeo<br/>só áudio / vídeo, câmera, tamanho da prévia"]
  Tomadas -- "Exportar" --> Exp["Janela Exportar<br/>alinhamento, ver vídeo, conteúdo, formato"]
  Looper -- "atraso do fone" --> Cal

  subgraph Settings["Configurações - modal com navegação lateral"]
    G1["AMP · GLOBAL<br/>LINE OUT, GLOBAL EQ, USB, POWER AMP IN, MIDI"]
    G2["APP<br/>Backup, Preferências, Sobre"]
    G3["NUVEM<br/>Nuvem (conta, presets, posts), Reportar bug / ideia"]
  end
```

## 2. Barra do topo

- **Canal**: abre o menu com os 4 canais do Katana-50 Gen 3 + PANEL. Uma bolinha azul no canto indica
  "editado, ainda não salvo" (sem deslocar o layout).
- **Reverter** (só ativo com alterações, pede confirmação): manda PATCH_SELECT do próprio canal, como o BTS.
- **Salvar**: grava o som atual no canal (sequência PATCH_WRITE do BTS, ver
  [protocolo.md](protocolo.md#45-gravar-no-canal-patch_write--export)). No PANEL abre a escolha do canal.
- Indicador de ligação: `USB`, `RECONECTANDO` (vigia) ou `SIMULADO`.
- Engrenagem: Configurações.

## 3. Abas

### Pedais

Pedalboard na ordem da CHAIN lida do amp, com a faixa do AMP. Tocar no ícone abre os knobs do bloco
(página do BTS para o tipo escolhido, valor editável por toque: aceita "1.3k", "2,5" etc.); o botão do pedal
liga/desliga; tocar no pedal já selecionado abre o seletor de tipo (switch "Nome do Katana" / "Pedal real").
Cada efeito tem três cores (verde, vermelho, amarelo) com tipo próprio; os botões de cor ficam empilhados à
direita do painel. Ícones dos pedais são desenhos próprios (sem logos), gerados por `tools/gen_icons.py`.

### EQ e mais

`EqTab.tsx` + `amp/eqModel.ts`: EQ 1 e EQ 2 (paramétrico ou GE-10 com sliders verticais), NS, SOLO (com EQ
e delay do solo), CONTOUR (OFF/1/2/3) e SEND/RETURN. Lê tudo de uma vez ao abrir.

### Presets

Biblioteca no celular (`presets.json`). Busca, filtro por estilo, grade ou lista (lembrado).

- Tocar = carregar no som atual (`writeTemp`, os canais não mudam).
- Segurar = renomear ou apagar (com Desfazer).
- "Guardar som atual" = lê o patch inteiro do amp.
- Seta ↓ = copiar os 4 canais do amp como presets (backup rápido).
- "Gravar em canal" = escolher canal, confirmar, carregar e gravar.
- **Nuvem** (09/12, opcional): com login, sincroniza ao abrir a aba e 2 s depois de cada mudança
  (`src/cloud/presetSync.ts`). Ícone de nuvem no topo (36 px fixos, só aparece conectado): ✓ ok, seta sincronizando,
  riscado sem conexão (com a fila esperando), ! erro; tocar = mostra o estado e sincroniza. Conflito (o mesmo preset
  mudou aqui e noutro aparelho) = ficam os dois, o daqui com "(aqui)" no nome — aviso no rodapé.

### Studio

Captura USB ligada enquanto a aba está aberta. Seletor no topo: **Tomadas | Estudo | Looper** (lembrado ao trocar
de aba do app e voltar; a música escolhida também).

- **Tomadas**: faixa da música (liga/desliga na gravação, resumo de velocidade/tom/A–B/clique, botão do fone com o
  atraso), formas de onda da música e da tomada (tocar = pular; prévia da câmera no canto ou grande ao lado), transporte
  (gravar, ▶ do item escolhido na lateral — a tomada em Tomadas, a música em Músicas —, Vídeo, Timbre, Exportar,
  Apagar); à direita **Tomadas | Músicas** (segurar uma música = Renomear / Apagar).
- **Estudo**: a música com ▶, forma de onda maior, um botão A–B (Marcar A → Marcar B → Limpar; segurar religa o último),
  velocidade e tom; abaixo clique/BPM, treino de velocidade, cortar e timbre da música; à direita a lista de músicas.
- **Looper**: ver [looper.md](looper.md).
- Janelas: **Fone e atraso** (calibração no captador ou tocando; não precisa de música, 8 s de aquecimento do fone),
  **Vídeo** (só áudio/vídeo, frontal/traseira, prévia pequena/grande), **Exportar** (alinhamento fino com ▶ Ouvir e
  "Usar este atraso no fone", ver o vídeo, conteúdo e formato).
- O **afinador** fica na barra de cima (ícone de diapasão), em qualquer aba.
- **Nuvem** (09/12, opcional): ícone de nuvem no transporte (ou segurar a tomada → "Enviar para a nuvem" / "Nuvem /
  Instagram") abre a janela **Nuvem · <tomada>** (`TakeCloudPanel.tsx`): enviar o M4A (mix com a música a 50 % se a
  tomada tem música; senão só a guitarra) + o `_video.mp4` se houver, com barra de progresso, erro e "Tentar de novo".
  Enviada = ☁ antes da duração na lista (`☁42%` enviando, `☁!` falhou; largura reservada). Com vídeo: **Publicar no
  Instagram** — legenda do modelo do servidor (editável, 2200), Publicar agora ou Agendar (dia/hora/min na hora do
  celular, vai em ISO com o fuso). A lista de posts fica em Configurações → Nuvem.

### Rotina de estudo (experimental)

`RoutineScreen.tsx` + `src/routine/`: rotina diária de ~30 min em 3 blocos (técnica, harmonia, vocabulário)
num ciclo A (posições) → B (conexão e ritmo) → C (expressão e ouvido) → D (pentatônica e modos gregos,
opcional no plano) → livre. Plano da semana (tom, escala da semana — maior, menor, pentatônicas, blues ou um
modo —, modo do dia D, 2 formas CAGED da escala e de acordes, grupo de cordas para tríades, par de cordas), ferramentas (digitações
sorteadas, braço com a escala e regiões CAGED aproximadas, tríades, campo harmônico + progressão sorteada,
divisões rítmicas, os 5 desenhos da pentatônica, modos com a nota característica destacada), sessão cronometrada e metrônomo por exercício. Progresso em `routine.json`.

## 4. Configurações

Modal com navegação lateral (`SettingsScreen.tsx`):

| Grupo | Página | O que faz |
|---|---|---|
| AMP · GLOBAL | LINE OUT, GLOBAL EQ, USB, POWER AMP IN, MIDI | Região SYSTEM `10 00 ..` com os mesmos rótulos e listas da janela SYSTEM do BTS (só o que o 50 Gen 3 mostra). Lê os blocos ao abrir, acompanha notificações, escreve na hora. Não marca o canal como alterado. **Escrita não testada no amp.** |
| APP | Backup | Backup completo (4 canais + SYSTEM), restaurar, compartilhar, importar. **Não testado no amp.** |
| APP | Preferências | Reduzir movimento (sistema/reduzir/normal), "Nome do Katana / Pedal real", qualidade do vídeo (720p/1080p/4K) |
| APP | Sobre | Versão do app e resposta do identity do amp |
| NUVEM | Nuvem | Endereços (URL da API, domínio do login do Cognito, client id do app; vazios = nuvem desligada), Entrar (login gerenciado no navegador, uma vez por aparelho) / Testar conexão / Sair deste aparelho, estado da sincronização dos presets, **posts do Instagram** (estado, abrir o post, cancelar agendado). |
| NUVEM | Reportar bug / ideia | Tipo, título, descrição; bug anexa log (anel `logRing`) e print da tela de antes das Configurações (miniatura, "Tirar o print"); ideia sem anexos por padrão. Avisa que a issue é pública e log/print privados. Mostra o nº/link da issue. |

**Atalho**: segurar a engrenagem abre direto em "Reportar bug / ideia". O print é tirado ao tocar (ou segurar) a
engrenagem, antes de o modal abrir (`src/cloud/screenshot.ts`, `react-native-view-shot`).

## 5. Componentes de UI

`src/ui/`: `Knob` (normal e compacto, arco animado), `VSlider`/`HSlider`, `EditableValue` (tocar no número
para digitar; Enter confirma, Esc cancela), `PedalIcon`, `TabIcon`, `Tuner`, `motion.ts` (transições e
preferência de movimento), `theme.ts` (fundo escuro, destaque azul `#1F6FEB` / `#58A6FF`).
