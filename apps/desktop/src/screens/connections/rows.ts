/**
 * A connection as Tools for agents' rows and header say it (board `tools.html`): its app and where — every folder, a
 * project by its name, a profile or a Codex home by its folder — and what needs the person, as a dot and a word: Older
 * version (an entry behind, from `update --check`), then how core says it stands. Nothing here draws.
 */
import type { UpdateCheckView } from '../../connections.ts';
import { shownFolder } from '../../lanes.ts';
import {
  CONNECTION_APP_LABELS,
  type ConnectionStatus,
  type ConnectionView,
  type RunningGateway,
  statusOf,
} from '../../mcp-connections.ts';
import type { ProjectV1 } from '../../workflows/types.ts';
import { lastPart } from '../projects/standing.ts';
import { MCP_COPY } from './copy.ts';

/** The version a connection's own entry starts, where `update --check` found it behind; null otherwise. */
export function behindVersion(view: ConnectionView, check: UpdateCheckView | null): string | null {
  if (check === null || view.entry === null || view.app === null || view.app === 'manual') return null;
  const entry = view.entry;
  return (
    check.behind.find(
      (each) =>
        each.client === view.app &&
        (each.name === null || each.name === entry.name) &&
        each.path === entry.path &&
        // One file can hold several entries of one app (Claude Code's every folder and its projects'): the scope says which.
        (each.scope === null || each.scope === (view.where?.scope ?? 'user')),
    )?.version ?? null
  );
}

/**
 * The project whose folder a connection's folder is, exactly: a connection's label names a project only for that
 * project's own folder (security review of §7: nearest-wins would call a connection for `~/work/foo` "Home"), where
 * everywhere else in the app the nearest project wins.
 */
export function projectAt(folder: string, projects: readonly ProjectV1[]): ProjectV1 | undefined {
  return projects.find((project) => project.folders.some((each) => each.folder === folder));
}

/** Where it is, in a word or two: every folder, a project's name, or a profile's or Codex home's folder. */
export function placeWords(view: ConnectionView, home: string | null, projects: readonly ProjectV1[]): string | null {
  const where = view.where;
  if (view.app === 'claude-code') {
    if (where?.scope === 'local' && where.folder !== null)
      return projectAt(where.folder, projects)?.name ?? lastPart(shownFolder(where.folder, home));
    if (where?.configDir != null) return shownFolder(where.configDir, home);
    return MCP_COPY.everyFolder;
  }
  if (view.app === 'codex' && where?.configDir != null) return shownFolder(where.configDir, home);
  return null;
}

/** A row's second line, and its header's quiet line: the app, then where (board: "Claude Code · every folder"). */
export function rowMeta(view: ConnectionView, home: string | null, projects: readonly ProjectV1[]): string {
  if (view.app === 'manual') return MCP_COPY.pasted;
  if (view.app === null) return view.readable ? 'An app this release doesn’t know' : 'Can’t be read';
  const place = placeWords(view, home, projects);
  return place === null ? CONNECTION_APP_LABELS[view.app] : `${CONNECTION_APP_LABELS[view.app]} · ${place}`;
}

/**
 * How it stands, for its row and header: Older version where its entry is behind, else core's word for it (Old key,
 * Not opened yet, Running now…). `quiet` is a state that needs nothing from the person: no row marks it.
 */
export function standingOf(
  view: ConnectionView,
  home: string | null,
  older: string | null,
  running?: readonly RunningGateway[],
): ConnectionStatus & { readonly quiet: boolean } {
  const status = statusOf(view, home, running);
  if (older !== null && status.tone === 'ok')
    return { tone: 'warn', word: MCP_COPY.olderVersion, line: status.line, quiet: false };
  return { ...status, quiet: status.tone === 'ok' };
}
