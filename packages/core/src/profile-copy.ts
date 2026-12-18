/**
 * The private copy of an organisation profile (design 2026-11-06-workspaces WS37): `<config>/profiles/<word>.json`,
 * owner-only in an owner-only folder, with the files an organisation keeps beside its profile as `<word>.updates.json`
 * and `<word>.agent-app.json`. So update and drift checks keep working when the original goes away, which amends the
 * 2026-10-02 design's "the bytes are not kept".
 *
 * It leaves the client secrets out — Google's, and the Linear app's (design 2026-11-26-linear-app-connect D1): they are in
 * the secret store already, and the profile designs keep them only there. So reading the copy back takes the store, and a
 * store that has lost a secret says to give the file again.
 *
 * `source` does not change: the record's path and SHA-256 stay the original's, as a person chose it, and an approval's
 * path binding is as it was. The record gains `kept: { sha256 }`, read only through `keptOf`, so a value this release
 * cannot read means no copy and never makes the configuration unreadable. Older releases keep it through their writes,
 * as the record is a loose object, and that is why the digest also covers the record's own SHA-256: an older release's
 * `org update` moves the record on and leaves the copy behind, and a copy of another profile than the one approved here
 * must not stand in for it. A copy that isn't the record's is not trusted (`keptIsTrusted`), and the person gives the
 * file again.
 *
 * Nothing here is a profile applied: `operations/organisations.ts` decides when a copy is written, in the same locked
 * step as the record. What a copy says is never applied at once (WS37 as amended): the copy exists so checks keep
 * working, and a file read from it says so (`fromCopy`), so that an update reads and reports, and asks first.
 */
import { createHash } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { OrganisationRecord } from './config.ts';
import { CommsError } from './errors.ts';
import { writeFileAtomic } from './fs.ts';
import { clientSecretRef } from './oauth-client-records.ts';
import {
  AGENT_APP_KIND,
  agentAppPathFor,
  type ExtensionRegistry,
  extensionSha256,
  KNOWN_EXTENSIONS,
  linearAppSecretRef,
  type OrganisationProfile,
  type ProfileFile,
  parseProfile,
  readAgentAppFile,
  readBounded,
  readUpdatesFile,
  shownText,
  updatesPathFor,
} from './organisations.ts';

/** The copy of `word`'s profile, in its owner-only folder. */
export function keptProfilePath(configDir: string, word: string): string {
  return join(configDir, 'profiles', `${word}.json`);
}

/** The copy's digest as the record holds it; none for a value this release cannot read. */
export function keptOf(record: OrganisationRecord | undefined): { sha256: string } | null {
  const kept = record?.kept as { sha256?: unknown } | null | undefined;
  return typeof kept?.sha256 === 'string' ? { sha256: kept.sha256 } : null;
}

/** Sorted keys at every depth, so the same profile always makes the same bytes. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, entry]) => entry !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, entry]) => [key, sorted(entry)]),
    );
  }
  return value;
}

const canonical = (value: unknown): string => `${JSON.stringify(sorted(value), null, 2)}\n`;

/** What a copy holds, as text: the profile, without its secret, and each file beside it that the original has. */
interface KeptBytes {
  profile: string;
  updates: string | null;
  agentApp: string | null;
}

/**
 * A copy's extensions: only what is known not to be secret. A known extension is what its own strict schema lets through,
 * and that schema is what says it holds no secret. An unknown one could hold anything, so a copy keeps its name, whether
 * it is required, the release it asks for, and its digest (the record lists what it skipped by that digest), and none of
 * its values.
 */
function keptExtensions(file: ProfileFile): Record<string, Record<string, unknown>> | undefined {
  const { extensions } = file.profile;
  if (extensions === undefined) return undefined;
  const kept: Record<string, Record<string, unknown>> = {};
  for (const [name, entry] of Object.entries(extensions)) {
    const { required, since, ...own } = entry;
    const known = KNOWN_EXTENSIONS.get(name)?.schema.safeParse(own);
    kept[name] =
      known?.success === true
        ? { required, since, ...(known.data as Record<string, unknown>) }
        : { required, since, [VALUES_LEFT_OUT]: file.extensionDigests?.[name] ?? extensionSha256(entry) };
  }
  return kept;
}

/** The key a copy's extension entry has when its values were left out: its digest, as the file held it. */
const VALUES_LEFT_OUT = 'keptWithoutValues';

/** The extension whose secret a copy holds as `hasSecret`, the store holding the secret itself. */
const LINEAR_APP_EXTENSION = 'linear-app';

/** The profile's own fields, by name. Every other object of a version-1 profile is strict, so nothing else can be here. */
function keptProfile(profile: OrganisationProfile, extensions: ReturnType<typeof keptExtensions>): unknown {
  const { agentcomms, version, organisation, label, gmail, slack } = profile;
  return {
    agentcomms,
    version,
    organisation,
    label,
    ...(gmail === undefined
      ? {}
      : { gmail: { clientId: gmail.clientId, projectId: gmail.projectId, serves: gmail.serves } }),
    ...(slack === undefined ? {} : { slack }),
    ...(extensions === undefined ? {} : { extensions }),
  };
}

function keptBytes(file: ProfileFile): KeptBytes {
  const { profile, updates, agentApp } = file;
  return {
    profile: canonical(keptProfile(profile, keptExtensions(file))),
    updates:
      updates === undefined
        ? null
        : canonical({ organisation: profile.organisation, max: updates.max, background: updates.background }),
    agentApp:
      agentApp === undefined || profile.slack === undefined
        ? null
        : canonical({
            agentcomms: AGENT_APP_KIND,
            version: 1,
            organisation: profile.organisation,
            slack: { workspace: profile.slack.workspace, appId: agentApp.appId },
          }),
  };
}

/**
 * One digest over all a copy holds, so an edit to a file beside the profile is seen as one to the profile is, and over
 * the SHA-256 of the file it was made from, so that it only ever stands for the profile the record says was approved.
 */
function digestOf(bytes: KeptBytes, original: string): string {
  return createHash('sha256')
    .update(JSON.stringify([original, bytes.profile, bytes.updates, bytes.agentApp]))
    .digest('hex');
}

/** The digest `file`'s copy has: pure, so a plan knows it before anything is written. */
export function keptDigest(file: ProfileFile): string {
  return digestOf(keptBytes(file), file.sha256);
}

/** One file of a copy, in the bounded read the profile itself has: a FIFO or a device here is no reason to hang. */
async function readIfThere(path: string): Promise<string | null> {
  const bytes = await readBounded(path, {
    unopened: (error) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    },
    noun: 'the private copy',
    size: 'a private copy',
  });
  return bytes === null ? null : bytes.toString('utf8');
}

async function readBytes(configDir: string, word: string): Promise<KeptBytes | null> {
  const path = keptProfilePath(configDir, word);
  const [profile, updates, agentApp] = await Promise.all([
    readIfThere(path),
    readIfThere(updatesPathFor(path)),
    readIfThere(agentAppPathFor(path)),
  ]);
  return profile === null ? null : { profile, updates, agentApp };
}

/** Whether the copy on disk is the one that digest names, made from the file with that SHA-256. */
export async function keptIsHeld(configDir: string, word: string, sha256: string, original: string): Promise<boolean> {
  try {
    const bytes = await readBytes(configDir, word);
    return bytes !== null && digestOf(bytes, original) === sha256;
  } catch {
    return false;
  }
}

/** Whether the record has a copy that can stand in for its file: this record's, and as it was written. */
export async function keptIsTrusted(configDir: string, word: string, record: OrganisationRecord): Promise<boolean> {
  const kept = keptOf(record);
  return kept !== null && (await keptIsHeld(configDir, word, kept.sha256, record.sha256));
}

/** Writes the copy, each file atomically and owner-only, replacing any before it, and answers its digest. */
export async function writeKeptProfile(
  configDir: string,
  word: string,
  file: ProfileFile,
): Promise<{ sha256: string }> {
  const bytes = keptBytes(file);
  const path = keptProfilePath(configDir, word);
  for (const [beside, text] of [
    [updatesPathFor(path), bytes.updates],
    [agentAppPathFor(path), bytes.agentApp],
  ] as const) {
    if (text === null) await rm(beside, { force: true });
    else await writeFileAtomic(beside, text);
  }
  // The profile last: it is what says there is a copy at all.
  await writeFileAtomic(path, bytes.profile);
  return { sha256: digestOf(bytes, file.sha256) };
}

/** Why a copy can't stand in for the file: the person gives the file again, as nothing else can put it right. */
function giveTheFile(word: string, why: string): CommsError {
  return new CommsError('BAD_DATA', `${why}, so "${shownText(word, 40)}" can't be read from it`, {
    hint: 'Add the file again: ask your organisation for it, and give it as the source of the update.',
  });
}

/**
 * The copy, read back as the file it stands in for: its path and SHA-256 the record's, so a plan sees the same bytes
 * from the same place, and the client secret from the store. Refused when it isn't what was written for this record,
 * and when the store has lost the secret. A file beside it keeps the record's SHA-256 only while the two say the same:
 * the record's caps can be tighter than the copy's (a tightening applies at once and leaves the copy be), and stamped
 * with the record's digest that difference would read as drift rather than as the loosening it is.
 */
export async function readKeptProfile(
  configDir: string,
  word: string,
  record: OrganisationRecord,
  clients: Readonly<Record<string, { clientId?: string | undefined }>>,
  readSecret: (ref: string) => Promise<string | null>,
  registry: ExtensionRegistry = KNOWN_EXTENSIONS,
): Promise<ProfileFile> {
  const kept = keptOf(record);
  const bytes = await readBytes(configDir, word).catch(() => {
    throw giveTheFile(word, 'the private copy of this profile can’t be read');
  });
  if (kept === null || bytes === null) throw giveTheFile(word, 'Agent Comms has no private copy of this profile');
  if (digestOf(bytes, record.sha256) !== kept.sha256) {
    throw giveTheFile(word, 'the private copy of this profile isn’t the profile approved here');
  }
  const document = JSON.parse(bytes.profile) as {
    gmail?: Record<string, unknown>;
    extensions?: Record<string, Record<string, unknown>>;
  };
  const extensionDigests: Record<string, string> = {};
  for (const [name, entry] of Object.entries(document.extensions ?? {})) {
    const digest = entry[VALUES_LEFT_OUT];
    if (typeof digest !== 'string') continue;
    // Made when this release's predecessor didn't know it, and this one does: it needs the values, and only the file has them.
    if (registry.has(name)) throw giveTheFile(word, `the private copy doesn’t hold what “${shownText(name, 40)}” says`);
    extensionDigests[name] = digest;
    delete entry[VALUES_LEFT_OUT];
  }
  if (document.gmail !== undefined) {
    const active = record.gmail?.active ?? null;
    /*
     * The store names a secret by its row, and a row can be replaced: the person's own client under this name holds the
     * person's own secret. So the secret is read only for the client this copy names: the row's, or, with the row gone,
     * the one the record last gave that name. Otherwise nothing can be put back without a secret that is this client's,
     * and giving the file again is the change that asks.
     */
    const row = active !== null && Object.hasOwn(clients, active) ? clients[active] : undefined;
    const named = row?.clientId ?? record.gmail?.generations.find((each) => each.name === active)?.clientId;
    if (active !== null && named !== document.gmail.clientId) {
      throw giveTheFile(
        word,
        `the OAuth client "${shownText(active, 40)}" now holds another client than this profile’s`,
      );
    }
    const secret = active === null ? null : await readSecret(clientSecretRef(active));
    if (secret === null) throw giveTheFile(word, 'the secret store no longer holds this profile’s client secret');
    document.gmail.clientSecret = secret;
  }
  /*
   * The Linear app's client secret (design 2026-11-26-linear-app-connect D1): the copy says only that the profile carries
   * one, and the store has it under the organisation's reference, as the record's is.
   */
  const linearApp = document.extensions?.[LINEAR_APP_EXTENSION];
  if (linearApp !== undefined && Object.hasOwn(linearApp, 'hasSecret')) {
    const carried = linearApp.hasSecret === true;
    delete linearApp.hasSecret;
    if (carried) {
      const secret = await readSecret(linearAppSecretRef(word));
      if (secret === null) {
        throw giveTheFile(word, 'the secret store no longer holds the client secret of this profile’s Linear app');
      }
      linearApp.clientSecret = secret;
    }
  }
  const profile = parseProfile(JSON.stringify(document));
  const path = keptProfilePath(configDir, word);
  const updates = await readUpdatesFile(updatesPathFor(path), profile);
  const agentApp = await readAgentAppFile(agentAppPathFor(path), profile);
  const { path: source } = record.source;
  const held = record.updates;
  const sameCaps = held?.max === updates?.max && held?.background === updates?.background;
  const heldAgent = record.slack?.apps.agent;
  return {
    path: source,
    sha256: record.sha256,
    profile,
    fromCopy: 'the file isn’t there any more',
    ...(Object.keys(extensionDigests).length === 0 ? {} : { extensionDigests }),
    ...(updates === undefined
      ? {}
      : {
          updates: {
            ...updates,
            path: updatesPathFor(source),
            sha256: sameCaps && held !== undefined ? held.sha256 : updates.sha256,
          },
        }),
    ...(agentApp === undefined
      ? {}
      : {
          agentApp: {
            ...agentApp,
            path: agentAppPathFor(source),
            sha256: heldAgent?.appId === agentApp.appId ? (heldAgent.sha256 ?? agentApp.sha256) : agentApp.sha256,
          },
        }),
  };
}

/** Takes the copy, and the files beside it. One already gone is no error. */
export async function removeKeptProfile(configDir: string, word: string): Promise<void> {
  const path = keptProfilePath(configDir, word);
  await Promise.all([updatesPathFor(path), agentAppPathFor(path), path].map((each) => rm(each, { force: true })));
}
