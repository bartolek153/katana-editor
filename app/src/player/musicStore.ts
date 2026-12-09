/**
 * Biblioteca de músicas guardada num JSON do app (`musicas.json`, padrão do presetStore) + importação
 * pelo seletor de arquivos e pelo "Compartilhar" de outros apps.
 *
 * Para receber arquivos compartilhados com o app em qualquer tela, este hook deve ficar montado num
 * nível alto (App) quando a aba Studio for construída; na tela de teste ele vive só nela.
 */
import * as DocumentPicker from 'expo-document-picker';
import { File, Paths } from 'expo-file-system';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { KatanaPlayer } from '../../modules/katana-player';
import {
  EMPTY_LIBRARY, MusicLibrary, PICKER_TYPES, Song, addSong, findDuplicate, parseMusicLibrary, removeSong,
  songFromImport, trimmedSong, updateSong,
} from './library';

const FILE = 'musicas.json';

function file() {
  return new File(Paths.document, FILE);
}

function load(): MusicLibrary {
  try {
    const f = file();
    return f.exists ? parseMusicLibrary(f.textSync()) : EMPTY_LIBRARY;
  } catch (e) {
    console.log('[musicas] não consegui ler:', e);
    return EMPTY_LIBRARY;
  }
}

function save(lib: MusicLibrary) {
  try {
    const f = file();
    if (!f.exists) f.create();
    f.writeSync(JSON.stringify(lib));
  } catch (e) {
    console.log('[musicas] não consegui salvar:', e);
  }
}

export type ImportItem = { uri: string; name?: string | null; mime?: string | null };
export type ImportStatus = { current: string; done: number; total: number } | null;

export function useMusicLibrary() {
  const [lib, setLib] = useState<MusicLibrary>(load);
  const [importing, setImporting] = useState<ImportStatus>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const libRef = useRef(lib);
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const commit = useCallback((next: MusicLibrary) => {
    libRef.current = next;
    setLib(next);
    save(next);
  }, []);

  /** Importa em fila (um arquivo por vez). Devolve as músicas novas (ou já existentes, se duplicadas). */
  const importItems = useCallback(
    (items: ImportItem[]): Promise<Song[]> => {
      const run = async () => {
        const out: Song[] = [];
        const errs: string[] = [];
        for (let i = 0; i < items.length; i++) {
          const it = items[i];
          setImporting({ current: it.name ?? it.uri.split('/').pop() ?? '…', done: i, total: items.length });
          try {
            if (!KatanaPlayer) throw new Error('módulo do player indisponível (precisa do app compilado)');
            const info = await KatanaPlayer.importAudio(it.uri, it.name ?? null);
            const dup = findDuplicate(libRef.current, info);
            if (dup) {
              await KatanaPlayer.deleteSong(info.file); // já tinha: não guarda duas cópias
              out.push(dup);
              continue;
            }
            const song = songFromImport(info);
            commit(addSong(libRef.current, song));
            out.push(song);
          } catch (e) {
            errs.push(`${it.name ?? it.uri}: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        setImporting(null);
        if (errs.length) setErrors((x) => [...x, ...errs]);
        return out;
      };
      const p = queue.current.then(run, run);
      queue.current = p;
      return p;
    },
    [commit],
  );

  /** Abre o seletor de arquivos do Android (várias músicas de uma vez). */
  const pick = useCallback(async (): Promise<Song[]> => {
    const r = await DocumentPicker.getDocumentAsync({ type: PICKER_TYPES, copyToCacheDirectory: false, multiple: true });
    if (r.canceled) return [];
    return importItems(r.assets.map((a) => ({ uri: a.uri, name: a.name, mime: a.mimeType ?? null })));
  }, [importItems]);

  // arquivos recebidos pelo Compartilhar / Abrir com: na abertura, com o app aberto e ao voltar
  const [shared, setShared] = useState<Song[]>([]);
  useEffect(() => {
    if (!KatanaPlayer) return;
    const drain = () => {
      const items = KatanaPlayer!.getPendingShares();
      if (items.length) importItems(items.map((s) => ({ uri: s.uri, mime: s.mime }))).then((songs) => songs.length && setShared(songs));
    };
    drain();
    const sub = KatanaPlayer.addListener('onShare', drain);
    const app = AppState.addEventListener('change', (s) => s === 'active' && drain());
    return () => {
      sub.remove();
      app.remove();
    };
  }, [importItems]);

  /** Apaga a música e os arquivos dela (original e cache). */
  const remove = useCallback(
    async (id: string) => {
      const s = libRef.current.songs.find((x) => x.id === id);
      commit(removeSong(libRef.current, id));
      if (s && KatanaPlayer) await KatanaPlayer.deleteSong(s.file).catch(() => {});
    },
    [commit],
  );

  /** Corta a música (já decodificada) no trecho [a, b) e adiciona o corte como música nova. */
  const trim = useCallback(
    async (id: string, a: number, b: number): Promise<Song> => {
      const s = libRef.current.songs.find((x) => x.id === id);
      if (!s) throw new Error('música não encontrada');
      if (!KatanaPlayer) throw new Error('módulo do player indisponível');
      const info = await KatanaPlayer.trimSong(s.file, a, b);
      const song = trimmedSong(s, info, a, b);
      commit(addSong(libRef.current, song));
      return song;
    },
    [commit],
  );

  /**
   * Música feita do mix de um loop (`wavPath`, pasta de exportação). A mesma sessão de novo substitui o arquivo
   * da música que já veio dela (o loop pode ter ganhado camadas); o nome dado na lista fica.
   */
  const fromLoop = useCallback(
    async (dir: string, wavPath: string, title: string, bpm: number | null): Promise<Song> => {
      if (!KatanaPlayer) throw new Error('módulo do player indisponível');
      const info = await KatanaPlayer.importAudio('file://' + wavPath, `${title}.wav`);
      const source = `loop:${dir}`;
      const old = libRef.current.songs.find((x) => x.sourceName === source);
      const base = songFromImport({ ...info, title, artist: null });
      const song: Song = {
        ...base,
        ...(old ? { id: old.id, title: old.title, added: old.added, timbre: old.timbre } : {}),
        artist: 'loop',
        sourceName: source,
        bpm,
        beatFrame: bpm ? 0 : null,
      };
      if (old) {
        commit({ ...libRef.current, songs: libRef.current.songs.map((x) => (x.id === old.id ? song : x)) });
        if (old.file !== song.file) await KatanaPlayer.deleteSong(old.file).catch(() => {});
      } else commit(addSong(libRef.current, song));
      return song;
    },
    [commit],
  );

  const update = useCallback(
    (id: string, patch: Parameters<typeof updateSong>[2]) => commit(updateSong(libRef.current, id, patch)),
    [commit],
  );

  const clearErrors = useCallback(() => setErrors([]), []);
  const clearShared = useCallback(() => setShared([]), []);

  return { lib, importing, errors, clearErrors, shared, clearShared, pick, importItems, remove, update, trim, fromLoop };
}

export type MusicStore = ReturnType<typeof useMusicLibrary>;
