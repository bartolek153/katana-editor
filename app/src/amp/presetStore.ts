/** Presets guardados num arquivo JSON do app (some só se o app for desinstalado). */
import { File, Paths } from 'expo-file-system';
import { useCallback, useEffect, useRef, useState } from 'react';
import { PatchDump, dumpReader, withName } from './patch';
import { EMPTY, Library, Preset, View, cleanName, newId, parseLibraryReport, removePreset } from './presets';
import { PanelState, loadPanel } from './panel';
import { attachLibrary, noteLocalChange } from '../cloud/presetSyncService';

const FILE = 'presets.json';
const TMP = 'presets.json.tmp';

function file(name = FILE) {
  return new File(Paths.document, name);
}

/** Guarda uma cópia do arquivo antes de sobrescrever (estava estragado ou tinha preset inválido). */
function backup(why: string): boolean {
  try {
    const name = `presets-estragado-${Date.now()}.json`;
    file().copySync(file(name));
    console.log(`[presets] ${why}: cópia guardada em ${name}`);
    return true;
  } catch (e) {
    console.log('[presets] não consegui guardar a cópia:', e);
    return false;
  }
}

/** false = não deu para ler o arquivo: não salvar por cima (perderia a biblioteca). */
let readable = true;

function load(): Library {
  try {
    const f = file();
    if (!f.exists) return EMPTY;
    const r = parseLibraryReport(f.textSync());
    if (r.corrupt) backup('arquivo ilegível');
    else if (r.dropped) backup(`${r.dropped} preset(s) inválido(s) descartado(s)`);
    return r.lib;
  } catch (e) {
    console.log('[presets] não consegui ler:', e);
    // sem cópia de segurança, não sobrescreve o arquivo (o que for guardado agora fica só na memória)
    readable = backup('arquivo não abriu');
    return EMPTY;
  }
}

/** Escreve num arquivo temporário e troca: se o app morrer no meio, o arquivo antigo continua inteiro. */
function save(lib: Library) {
  if (!readable) {
    console.log('[presets] arquivo não foi lido; não vou sobrescrever');
    return;
  }
  const text = JSON.stringify(lib);
  try {
    const tmp = file(TMP);
    tmp.create({ overwrite: true });
    tmp.writeSync(text);
    tmp.moveSync(file(), { overwrite: true });
  } catch (e) {
    console.log('[presets] troca atômica falhou, gravando direto:', e);
    try {
      const f = file();
      if (!f.exists) f.create();
      f.writeSync(text);
    } catch (e2) {
      console.log('[presets] não consegui salvar:', e2);
    }
  }
}

export function usePresets() {
  const [lib, setLib] = useState<Library>(load);
  const [summaries, setSummaries] = useState<Record<string, PanelState>>({});
  /** Preset carregado por último no amp (selo "NO AMP"). */
  const [activeId, setActiveId] = useState<string | null>(null);
  const libRef = useRef(lib);

  /** Mudança feita aqui (vira pendência para a nuvem). */
  const commit = useCallback((next: Library) => {
    const prev = libRef.current.presets;
    libRef.current = next;
    setLib(next);
    save(next);
    if (next.presets !== prev) noteLocalChange(prev, next.presets);
  }, []);

  // a sincronização com a nuvem (src/cloud/presetSyncService.ts) lê e muda a lista sem marcar pendências
  useEffect(() => {
    attachLibrary({
      list: () => libRef.current.presets,
      apply: (fn) => {
        const next = { ...libRef.current, presets: fn(libRef.current.presets) };
        libRef.current = next;
        setLib(next);
        save(next);
      },
    });
    return () => attachLibrary(null);
  }, []);

  // resumo de cada preset (amp, pedais ligados) lido do próprio dump, como se fosse o amp
  useEffect(() => {
    let alive = true;
    (async () => {
      const out: Record<string, PanelState> = {};
      for (const p of lib.presets) {
        try {
          out[p.id] = summaries[p.id] ?? (await loadPanel(dumpReader(p.dump)));
        } catch (e) {
          console.log('[presets] resumo falhou', p.name, e);
        }
      }
      if (alive) setSummaries(out);
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lib.presets]);

  const add = useCallback(
    (name: string, tag: string, dump: PatchDump, from?: string): Preset => {
      const nm = cleanName(name) || 'Sem nome';
      const p: Preset = { id: newId(), name: nm, tag, created: Date.now(), from, dump: withName(dump, nm) };
      commit({ ...libRef.current, presets: [p, ...libRef.current.presets] });
      return p;
    },
    [commit],
  );

  const addMany = useCallback(
    (items: { name: string; tag: string; dump: PatchDump; from?: string }[]) => {
      const now = Date.now();
      const ps = items.map((it, i) => {
        const name = cleanName(it.name) || 'Sem nome';
        return { id: newId(now + i), name, tag: it.tag, created: now - i, from: it.from, dump: withName(it.dump, name) };
      });
      commit({ ...libRef.current, presets: [...ps, ...libRef.current.presets] });
    },
    [commit],
  );

  const update = useCallback(
    (id: string, patch: { name?: string; tag?: string }) => {
      commit({
        ...libRef.current,
        presets: libRef.current.presets.map((p) => {
          if (p.id !== id) return p;
          const name = patch.name != null ? cleanName(patch.name) || p.name : p.name;
          const tag = patch.tag || p.tag;
          return { ...p, name, tag, dump: withName(p.dump, name) };
        }),
      });
    },
    [commit],
  );

  /** Apaga e devolve uma função para desfazer (volta só esse preset, no mesmo lugar). */
  const remove = useCallback(
    (id: string) => {
      const r = removePreset(libRef.current.presets, id);
      commit({ ...libRef.current, presets: r.list });
      return () => commit({ ...libRef.current, presets: r.restore(libRef.current.presets) });
    },
    [commit],
  );

  const setView = useCallback((view: View) => commit({ ...libRef.current, view }), [commit]);

  return { lib, summaries, activeId, setActiveId, add, addMany, update, remove, setView };
}

export type Presets = ReturnType<typeof usePresets>;
