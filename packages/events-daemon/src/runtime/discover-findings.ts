import type { DatabaseSync } from 'node:sqlite';
import { CommsError, type Config, type ConfigStore, readTenants } from '@agentcomms/core';
import { printRuleText } from '@agentcomms/events';
import {
  type KeptFindingChangeResult,
  type KeptFindingShowResult,
  type KeptFindingsListResult,
  type KeptFindingWriteupResult,
  parseKeptFindingMadeRequest,
  parseKeptFindingRequest,
  parseKeptFindingsListRequest,
  parseKeptFindingWriteupRequest,
  parseWorkflowFindRequest,
  type WorkflowFindResult,
} from '../domain/discover-findings.ts';
import { envelopedWriteup, parseWorkflowWriteupRequest } from '../domain/workflow-discover-writeup.ts';
import type { DiscoverFindingStore } from '../store/discover-findings.ts';
import { workflowRemovedAt } from '../store/workflow-removals.ts';
import type { FindDocument, FindEngine } from './find/types.ts';
import {
  analyseChoiceEnabled,
  type WorkflowDiscoverService,
  type WorkspaceWorkflowVersion,
  workspaceWorkflowVersions,
} from './workflow-discover.ts';

/*
 * Kept findings, the event service's side of the app's seven calls (kept findings design 2026-11-23 §6–§9, §12; plan
 * S1.3): the workspace's kept findings listed, one opened, its write-up written once and kept, Not useful and its Undo,
 * made into a workflow, and find over the workspace's workflows and kept findings together. Each is the person's own: the
 * owner takes them only from the person's origin, never with an agent window's caller, and no tool reaches them. An id
 * kept under another workspace is missing, and changes nothing.
 */

/** How much of a workflow's rule text find reads (design §7). */
export const FIND_RULE_TEXT_CHARS = 1000;

/** A workflow's find document: its name with dashes and underscores read as spaces, then its rule text's start. */
export function workflowFindDocument(workflow: WorkspaceWorkflowVersion): FindDocument {
  let text: string;
  try {
    text = printRuleText(workflow.document);
  } catch {
    text = '';
  }
  return {
    kind: 'workflow',
    id: workflow.ruleId,
    version: workflow.versionId,
    text: [workflow.ruleId.replace(/[-_]+/gu, ' '), [...text].slice(0, FIND_RULE_TEXT_CHARS).join('')].join('\n'),
  };
}

export interface DiscoverFindingsServiceOptions {
  readonly store: DiscoverFindingStore;
  /** What says which workspaces there are and which AI accounts each may use. */
  readonly config: Pick<ConfigStore, 'load'>;
  /** The write-up's ask, shared with Discover's: the AI that found a finding, or the workspace's Analyse account. */
  readonly discover: Pick<WorkflowDiscoverService, 'writeupFor'>;
  /** The event database: the workspace's workflows for find, and whether a made workflow exists. */
  readonly database: DatabaseSync;
  /** The find engine: words, and meaning on this Mac's own model when there is one. */
  readonly find: FindEngine;
}

const MISSING: { readonly kind: 'missing' } = Object.freeze({ kind: 'missing' });

/** Only a workspace there is: another is never reached from here. */
function assertWorkspace(config: Config, workspace: string): void {
  if (!readTenants(config).has(workspace))
    throw new CommsError('NOT_FOUND', 'there is no workspace by that word', {
      hint: 'workspaces list gives every workspace.',
    });
}

export class DiscoverFindingsService {
  readonly #store: DiscoverFindingStore;
  readonly #config: Pick<ConfigStore, 'load'>;
  readonly #discover: Pick<WorkflowDiscoverService, 'writeupFor'>;
  readonly #database: DatabaseSync;
  readonly #find: FindEngine;

  constructor(options: DiscoverFindingsServiceOptions) {
    this.#store = options.store;
    this.#config = options.config;
    this.#discover = options.discover;
    this.#database = options.database;
    this.#find = options.find;
  }

  /** `workflow findings list`: every kept finding not removed, made ones carrying their workflow (design §9, §11). */
  async list(args: Readonly<Record<string, unknown>>): Promise<KeptFindingsListResult> {
    const { workspace } = parseKeptFindingsListRequest(args);
    return { kind: 'findings', findings: await this.#store.list(workspace) };
  }

  /** `workflow finding show`: one, opened, its mark cleared (design §8). */
  async show(args: Readonly<Record<string, unknown>>): Promise<KeptFindingShowResult> {
    const { workspace, id } = parseKeptFindingRequest(args);
    const finding = await this.#store.show(workspace, id);
    return finding === null ? MISSING : { kind: 'finding', finding };
  }

  /**
   * `workflow finding writeup` (design §8): the kept write-up when there is one, asked of nobody; else one asked over the
   * kept basis — of the AI picked under Run on, the AI that found it while it is still enabled there, or the workspace's
   * Analyse account — kept, raw, in the sealed record, and returned enveloped. A failure keeps nothing.
   */
  async writeup(args: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<KeptFindingWriteupResult> {
    const request = parseKeptFindingWriteupRequest(args);
    const basis = await this.#store.basis(request.workspace, request.id);
    if (basis === null) return MISSING;
    if (basis.writeup !== null && basis.writeupProvider !== null)
      return { kind: 'writeup', provider: basis.writeupProvider, writeup: envelopedWriteup(basis.writeup) };
    const config = await this.#config.load();
    assertWorkspace(config, request.workspace);
    const provider =
      request.provider ??
      (basis.provider !== null && analyseChoiceEnabled(config, request.workspace, basis.provider)
        ? basis.provider
        : undefined);
    // Read again as any write-up request is: what was kept from a discover is held to the same bounds.
    const asked = parseWorkflowWriteupRequest({
      workspace: basis.workspace,
      ...(provider === undefined ? {} : { provider }),
      finding: basis.finding,
      group: basis.group,
      authors: basis.authors,
      items: basis.items,
      facts: basis.facts,
    });
    const result = await this.#discover.writeupFor(asked, signal);
    if (result.kind !== 'writeup') return result;
    await this.#store.setWriteup(request.workspace, request.id, result.writeup, result.provider, basis.foundAt);
    return { ...result, writeup: envelopedWriteup(result.writeup) };
  }

  /** `workflow finding remove`: Not useful (design §6). */
  remove(args: Readonly<Record<string, unknown>>): KeptFindingChangeResult {
    const { workspace, id } = parseKeptFindingRequest(args);
    return this.#store.remove(workspace, id);
  }

  /** `workflow finding restore`: Undo, inside the 30 seconds (design §6). */
  restore(args: Readonly<Record<string, unknown>>): KeptFindingChangeResult {
    const { workspace, id } = parseKeptFindingRequest(args);
    return this.#store.restore(workspace, id);
  }

  /** `workflow finding made`: made into a workflow that exists and is not removed (design §9). */
  made(args: Readonly<Record<string, unknown>>): KeptFindingChangeResult {
    const { workspace, id, ruleId } = parseKeptFindingMadeRequest(args);
    const stored = this.#database.prepare('SELECT 1 AS found FROM rule_versions WHERE rule_id = ? LIMIT 1').get(ruleId);
    if (stored === undefined || workflowRemovedAt(this.#database, ruleId) !== null)
      throw new CommsError('NOT_FOUND', `there is no workflow ${ruleId}`, { details: { reason: 'WORKFLOW_MISSING' } });
    return this.#store.made(workspace, id, ruleId);
  }

  /**
   * `workflow find` (design §7): the workspace's workflows — each its name and the start of its latest version's rule
   * text — and its kept findings not removed or made — each its title, what the person did, its words and its write-up's
   * lines, never a message — ranked together by the find engine.
   */
  async find(args: Readonly<Record<string, unknown>>): Promise<WorkflowFindResult> {
    const { workspace, words } = parseWorkflowFindRequest(args);
    const config = await this.#config.load();
    assertWorkspace(config, workspace);
    const documents: FindDocument[] = [
      ...workspaceWorkflowVersions(this.#database, config, workspace).map(workflowFindDocument),
      ...(await this.#store.forFind(workspace)).map((finding) => ({ kind: 'finding' as const, ...finding })),
    ];
    return { kind: 'found', ...(await this.#find.find(words, documents)) };
  }
}
