/**
 * The Linear teams the editor has read (design 2026-11-22-describe-linear §4.1, §12 "Stale values"): opening a Linear
 * step's settings reads its team, by its connection's own key (`integration show linear --connection --team`), once
 * for the editor. What was read fills the step's lists — projects, statuses, labels, people — and tells the checks which
 * of the step's values Linear no longer has, so its field, its box and the toolbar can say so. Activation stays the
 * gate: this only says it sooner.
 *
 * Outside an editor (a step's settings drawn alone) a read is the step's own. Every name read is Linear's admins'
 * words, shown as outside text.
 */
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { readLinearTeam } from '../../integrations.ts';
import { type CliResult, errorMessage } from '../../ipc.ts';
import { type LinearReads, type LinearTeamRead, linearReadKey } from '../../workflows/linear-gone.ts';

export interface LinearReadsStore {
  readonly reads: LinearReads;
  /** Reads the team, unless it is read or being read. */
  readonly request: (connection: string, team: string) => void;
}

const LinearReadsContext = createContext<LinearReadsStore | null>(null);

/** The editor's reads; null outside one. */
export function useLinearReads(): LinearReadsStore | null {
  return useContext(LinearReadsContext);
}

function failure(result: CliResult | null, thrown: string | null): string {
  if (thrown !== null) return thrown;
  return result?.status === 'failed' ? result.message : 'Its answer could not be read.';
}

/** The store itself: one per editor. */
function useStore(): LinearReadsStore {
  const bridge = useBridge();
  const [reads, setReads] = useState<LinearReads>(new Map());
  const asked = useRef(new Set<string>());
  const live = useRef(true);
  useEffect(
    () => () => {
      live.current = false;
    },
    [],
  );
  const request = useCallback(
    (connection: string, team: string) => {
      const key = linearReadKey(connection, team);
      if (connection === '' || team === '' || asked.current.has(key)) return;
      asked.current.add(key);
      setReads((before) => new Map(before).set(key, { state: 'reading' }));
      void (async () => {
        let result: CliResult | null = null;
        let thrown: string | null = null;
        try {
          result = await bridge.cli({ kind: 'integrationShow', integration: 'linear', connection, team });
        } catch (error) {
          thrown = errorMessage(error);
        }
        const read = result?.status === 'ok' ? readLinearTeam(result.data) : null;
        if (!live.current) return;
        // A failed read may be asked again, when the step is opened again.
        if (read === null) asked.current.delete(key);
        setReads((before) =>
          new Map(before).set(
            key,
            read === null ? { state: 'failed', reason: failure(result, thrown) } : { state: 'read', read },
          ),
        );
      })();
    },
    [bridge],
  );
  return useMemo(() => ({ reads, request }), [reads, request]);
}

/** The editor's reads, for everything inside it. */
export function LinearReadsProvider({ store, children }: { store: LinearReadsStore; children: ReactNode }) {
  return <LinearReadsContext.Provider value={store}>{children}</LinearReadsContext.Provider>;
}

/** The store an editor makes and provides. */
export const useLinearReadsStore = useStore;

/**
 * One team's read, asked for when it is first needed: through the editor's store when there is one, so its checks see
 * it too; else the caller's own. Null for no team yet.
 */
export function useTeamRead(connection: string | null, team: string | null): LinearTeamRead | null {
  const shared = useLinearReads();
  const own = useStore();
  const store = shared ?? own;
  const { request } = store;
  useEffect(() => {
    if (connection !== null && team !== null) request(connection, team);
  }, [connection, team, request]);
  return connection === null || team === null ? null : (store.reads.get(linearReadKey(connection, team)) ?? null);
}
