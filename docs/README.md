# Documentação do Katana Editor

Documentação de engenharia do app Android que edita o BOSS Katana-50 Gen 3 por USB e grava o áudio do amp.
Os diagramas estão em Mermaid (o GitHub desenha direto no Markdown).

| Documento | Conteúdo | Diagramas |
|---|---|---|
| [arquitetura.md](arquitetura.md) | Restrições, camadas, componentes, implantação, concorrência, decisões | camadas, componentes, implantação |
| [protocolo.md](protocolo.md) | USB, USB-MIDI, SysEx Roland, mapa de endereços, sequências | conexão, edição, notificações, troca de canal, gravar patch, vigia |
| [audio.md](audio.md) | Captura, relógio comum, player, tocar junto, mix, exportação, vídeo, afinador, BPM | pipeline da captura, player, gravar junto, exportação, vídeo, afinador |
| [looper.md](looper.md) | Looper de camadas: estados, agenda, alinhamento das voltas, mixer, arquivos | máquina de estados, alinhamento |
| [dados.md](dados.md) | Formatos JSON e de áudio (presets, músicas, prefs, rotina, backup, `.sync.json`, `.video.json`, `session.json`) | modelo de dados |
| [arquivos-android.md](arquivos-android.md) | Onde cada arquivo fica no celular (filesDir, cache, armazenamento externo, MediaStore) | árvore + fluxo entre pastas |
| [telas.md](telas.md) | Navegação, abas, janelas, Configurações | mapa de navegação |
| [backend-deploy.md](backend-deploy.md) | Backend na AWS: passo a passo de criação (CLI/console), GitHub Actions, SSM, custos | — |
| [backend-dados.md](backend-dados.md) | Backend: tabela do DynamoDB, status de posts/tomadas/reportes, quando cada coisa expira | — |
| [testes.md](testes.md) | Testes automáticos, compilação/instalação, o que já foi testado no aparelho | — |

Outras fontes no repositório:

- [`CLAUDE.md`](../CLAUDE.md): diário técnico detalhado do projeto (descobertas, decisões, pendências).
- [`docs/planos/PLANO_GRAVACAO.md`](planos/PLANO_GRAVACAO.md): plano e resultados da validação da captura de áudio.
- Comentários no topo de cada arquivo de código: a explicação mais próxima do que o código faz.
