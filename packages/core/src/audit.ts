import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RetainedApproval } from './approval-maintenance.ts';
import type { SendPolicy } from './config.ts';
import { connectionOfThisProcess } from './connections.ts';
import type { AppApprover } from './desktop-origin.ts';
import { appendPrivateLine } from './fs.ts';

/**
 * Every mailbox write leaves one line here: what was done, to which inbox, with which ids and outcome. Never message
 * bodies, never secrets — recipient *domains* only, so the log can be shared when asking for help.
 */
export interface AuditRecord {
  at: string;
  /** Immutable inbox id; `alias` is the label at the time. */
  inboxId: string;
  alias?: string;
  operation: string;
  /** `started` marks the first half of a change recorded before it is made; a later record for the same ids ends it. */
  outcome: 'ok' | 'refused' | 'failed' | 'started';
  ids?: Record<string, string | string[] | CondensedIds>;
  recipientDomains?: string[];
  /**
   * Full canonical recipient addresses. Only a send writes these: for every other operation the domains are enough,
   * and storing less is better — but when mail has actually left, "who did it go to" is the first question anyone
   * asks afterwards, and a domain does not answer it.
   */
  recipients?: string[];
  approvalId?: string;
  reason?: string;
  /** The process that performed the work; daemon work keeps its caller separately in `origin`. */
  surface?: 'cli' | 'mcp' | 'app' | 'daemon';
  /** The requesting client surface; autonomous work is `daemon`/`daemon`. */
  origin?: 'cli' | 'mcp' | 'app' | 'daemon';
  /**
   * The MCP connection a line is about, or the one the call came through (single-server design D11, §7): its id, never
   * its key or the key's hash.
   */
  connection?: string;
  /**
   * Who approved a change, when it was the person in the desktop app (0.32.0): the approval answered through the app
   * channel, as judge setup's disclosures are (`approvedVia: 'app'` on the record). `desktop-app` when the release app
   * started the command (`desktopAppOrigin`, macOS); `desktop-app (test build)` for the local test build, which speaks
   * only for a test profile; `session-board` when Session Board's release did, from 0.39.0 (no earlier release took it).
   * `desktop-app (unattested)`, on Windows and Linux, where nothing is checked, names only a
   * refusal: there the change is approved at the person's terminal (the second look at 0.33.0).
   */
  approvedBy?: AppApprover | 'desktop-app (unattested)';
  /**
   * The policy that decided how this was approved. Written by change approvals, where it is the whole question
   * afterwards: a loosening a person typed a code for and one an agent claimed after a yes in chat look the same in
   * the configuration, and only this line tells them apart.
   */
  policy?: SendPolicy;
  /**
   * What daily retention deleted (`operation: 'approval.retained'`, design 2026-10-05 §D9): the approval's kind, its
   * final state, when it finished and any provider id — never its content or a recipient. Appended durably before the
   * record is unlinked, so the audit log keeps the terminal history the approval directory no longer does.
   */
  retained?: RetainedApproval;
}

/** Large id lists are condensed so every audit line stays small enough to be appended atomically. */
export interface CondensedIds {
  count: number;
  sha256: string;
  first: string[];
}

const MAX_LISTED_IDS = 20;

function condense(ids: AuditRecord['ids']): AuditRecord['ids'] {
  if (!ids) return ids;
  const out: NonNullable<AuditRecord['ids']> = {};
  for (const [key, value] of Object.entries(ids)) {
    if (Array.isArray(value) && value.length > MAX_LISTED_IDS) {
      out[key] = {
        count: value.length,
        sha256: createHash('sha256')
          .update([...value].sort().join('\n'))
          .digest('hex'),
        first: value.slice(0, MAX_LISTED_IDS),
      };
    } else {
      out[key] = value;
    }
  }
  return out;
}

export class AuditLog {
  readonly directory: string;
  readonly #now: () => Date;

  constructor(stateDir: string, now: () => Date = () => new Date()) {
    this.directory = join(stateDir, 'audit');
    this.#now = now;
  }

  async append(
    record: Omit<AuditRecord, 'at'> & { at?: string },
    options: { durable?: boolean } = {},
  ): Promise<AuditRecord> {
    const at = record.at ?? this.#now().toISOString();
    // A line a part of an MCP connection writes names the connection it came through (single-server design §7).
    const connection = record.connection ?? connectionOfThisProcess();
    const full: AuditRecord = {
      ...record,
      ...(connection === undefined ? {} : { connection }),
      at,
      ...(record.ids ? { ids: condense(record.ids) as NonNullable<AuditRecord['ids']> } : {}),
    };
    await appendPrivateLine(join(this.directory, `${at.slice(0, 7)}.jsonl`), JSON.stringify(full), options);
    return full;
  }

  /** The most recent records, newest last, optionally filtered by inbox and a lower time bound. */
  async tail(options: { limit?: number; inbox?: string; since?: string } = {}): Promise<AuditRecord[]> {
    const limit = options.limit ?? 50;
    let files: string[];
    try {
      files = (await readdir(this.directory)).filter((name) => /^\d{4}-\d{2}\.jsonl$/.test(name)).sort();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    const out: AuditRecord[] = [];
    for (const file of files.reverse()) {
      const lines = (await readFile(join(this.directory, file), 'utf8')).split('\n').filter(Boolean).reverse();
      for (const line of lines) {
        let record: AuditRecord;
        try {
          record = JSON.parse(line) as AuditRecord;
        } catch {
          continue;
        }
        if (options.inbox && record.inboxId !== options.inbox && record.alias !== options.inbox) continue;
        if (options.since && record.at < options.since) return out.reverse();
        out.push(record);
        if (out.length >= limit) return out.reverse();
      }
    }
    return out.reverse();
  }
}

/** The domains of a list of addresses, lower-cased and de-duplicated, for audit records. */
export function recipientDomains(addresses: readonly string[]): string[] {
  const domains = new Set<string>();
  for (const address of addresses) {
    const at = address.lastIndexOf('@');
    if (at > 0) domains.add(withoutTrailingBracketsOrSpace(address.slice(at + 1).toLowerCase()));
  }
  return [...domains].sort();
}

/**
 * The text without the `>` and white space at its end, read from the end. `/[>\s]+$/` did the same, but tried a run
 * of them from each of its characters to the end, and on a run that something else ended, failed every time: the time
 * grew with the square of the run (code scanning, js/polynomial-redos).
 */
function withoutTrailingBracketsOrSpace(text: string): string {
  let end = text.length;
  while (end > 0 && /[>\s]/.test(text[end - 1] ?? '')) end--;
  return text.slice(0, end);
}
