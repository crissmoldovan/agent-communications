/**
 * What Discover kept, for Workflows' list (kept findings design 2026-11-23 §11): `workflow findings list` for each
 * workspace in view, read when the list opens and again when the list is told (a Discover run ended, one was removed, put
 * back or made). Only an event service that has Discover workflows keeps them; on an older one, or when the read fails,
 * there is nothing (`rows` null) and the list stands without the group — never an error page. Every text a row holds is
 * enveloped, someone else's words.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useBridge } from '../../../bridge-context.tsx';
import { useAppData } from '../../../data.tsx';
import { supports } from '../../../gates.ts';
import type { KeptFindingRowV1 } from '../../../ipc.ts';
import { useTenantView } from '../../tenant/TenantProvider.tsx';
import { readKeptList } from './read-kept.ts';

/** A kept finding's row, with the workspace it was kept in: every call about it names that workspace. */
export interface KeptRow extends KeptFindingRowV1 {
  readonly workspace: string;
}

/** A kept finding by its workspace and id. */
export interface KeptRef {
  readonly workspace: string;
  readonly id: string;
}

export interface KeptFindings {
  /** The event service keeps findings: the list reads them, and find asks it. */
  readonly supported: boolean;
  /** The workspaces in view, each read on its own. */
  readonly workspaces: readonly string[];
  /** The rows, not yet made into a workflow; null while none can be read (an older event service, a failed read). */
  readonly rows: readonly KeptRow[] | null;
  /** Reads them again. */
  reload(): Promise<void>;
  /** Its mark gone once it is opened (`workflow finding show` clears it), without reading the list again. */
  clearMark(ref: KeptRef): void;
}

/** The list's rows of `workspace`'s kept findings: those made into a workflow left out, each with its workspace. */
function listedIn(rows: readonly KeptFindingRowV1[], workspace: string): KeptRow[] {
  return rows.flatMap((row) => (row.made === null ? [{ ...row, workspace }] : []));
}

/** Whether this machine's event service keeps Discover's findings: the release that has Discover workflows. */
export function useKeptFindingsSupported(): boolean {
  const { eventsVersion } = useAppData();
  const events = eventsVersion !== 'absent' && eventsVersion.state === 'ready' ? eventsVersion.value : null;
  return supports(events, 'discoverWorkflows');
}

export function useKeptFindings(): KeptFindings {
  const bridge = useBridge();
  const supported = useKeptFindingsSupported();
  const { view, tenants } = useTenantView();
  const words = view.kind === 'one' ? view.word : tenants.map((each) => each.word).join(' ');
  const workspaces = useMemo(() => (words === '' ? [] : words.split(' ')), [words]);
  const [rows, setRows] = useState<readonly KeptRow[] | null>(null);
  const latest = useRef<symbol | null>(null);

  // Opening joins a read already out for a workspace (the editor's, beside the list); a reload after a change reads anew.
  const read = useCallback(
    async (join: boolean) => {
      const own = Symbol('kept-findings');
      latest.current = own;
      if (!supported || workspaces.length === 0) {
        setRows(null);
        return;
      }
      const lists = await Promise.all(
        workspaces.map(async (workspace) => {
          const listed = await readKeptList(bridge, workspace, { join });
          return listed === null ? null : listedIn(listed, workspace);
        }),
      );
      // An older read that answers after a newer one is never shown.
      if (latest.current !== own) return;
      const answered = lists.filter((each): each is KeptRow[] => each !== null);
      setRows(answered.length === 0 ? null : answered.flat());
    },
    [bridge, supported, workspaces],
  );
  const reload = useCallback(() => read(false), [read]);

  useEffect(() => {
    void read(true);
  }, [read]);

  const clearMark = useCallback((ref: KeptRef) => {
    setRows(
      (now) =>
        now?.map((row) => (row.workspace === ref.workspace && row.id === ref.id ? { ...row, mark: null } : row)) ??
        null,
    );
  }, []);

  return { supported, workspaces, rows, reload, clearMark };
}
