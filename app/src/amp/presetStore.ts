/** Presets guardados num arquivo JSON do app (some só se o app for desinstalado). */
import { File, Paths } from 'expo-file-system';
import { useCallback, useEffect, useRef, useState } from 'react';
import { PatchDump, dumpReader, withName } from './patch';
import { EMPTY, Library, Preset, View, cleanName, newId, parseLibrary } from './presets';
import { PanelState, loadPanel } from './panel';

const FILE = 'presets.json';

function file() {
  return new File(Paths.document, FILE);
}

function load(): Library {
  try {
    const f = file();
    return f.exists ? parseLibrary(f.textSync()) : EMPTY;
  } catch (e) {
    console.log('[presets] não consegui ler:', e);
    return EMPTY;
  }
}

function save(lib: Library) {
  try {
    const f = file();
    if (!f.exists) f.create();
    f.writeSync(JSON.stringify(lib));
  } catch (e) {
    console.log('[presets] não consegui salvar:', e);
  }
}

export function usePresets() {
  const [lib, setLib] = useState<Library>(load);
  const [summaries, setSummaries] = useState<Record<string, PanelState>>({});
  /** Preset carregado por último no amp (selo "NO AMP"). */
  const [activeId, setActiveId] = useState<string | null>(null);
  const libRef = useRef(lib);

  const commit = useCallback((next: Library) => {
    libRef.current = next;
    setLib(next);
    save(next);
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
      const ps = items.map((it, i) => ({
        id: newId(now + i), name: cleanName(it.name) || 'Sem nome', tag: it.tag, created: now - i, from: it.from, dump: it.dump,
      }));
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
          return { ...p, ...patch, name, dump: withName(p.dump, name) };
        }),
      });
    },
    [commit],
  );

  /** Apaga e devolve uma função para desfazer. */
  const remove = useCallback(
    (id: string) => {
      const before = libRef.current;
      commit({ ...before, presets: before.presets.filter((p) => p.id !== id) });
      return () => commit({ ...libRef.current, presets: before.presets });
    },
    [commit],
  );

  const setView = useCallback((view: View) => commit({ ...libRef.current, view }), [commit]);

  return { lib, summaries, activeId, setActiveId, add, addMany, update, remove, setView };
}

export type Presets = ReturnType<typeof usePresets>;
