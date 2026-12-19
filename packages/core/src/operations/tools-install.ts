import { lstat, rm } from 'node:fs/promises';
import type { GatedChange } from '../change-flow.ts';
import type { ChangeSurface } from '../changes.ts';
import { CHANNELS, type Channel, serverFacts, serverLabel } from '../channel-servers.ts';
import type { Core } from '../core.ts';
import { CommsError } from '../errors.ts';
import { exchangePointer, launcherName, launcherPaths, writeLauncher } from '../launcher.ts';
import {
  type InstallContext,
  installManagedRuntime,
  type McpProduct,
  managedRuntimeDir,
  reusableRuntime,
} from '../mcp-install.ts';
import { nodeProgram } from '../node-program.ts';
import { withPersonUpdateLock } from '../update-lock.ts';
import type { VerifiedProvenance } from '../update-provenance.ts';
import {
  BUILT_BY,
  type ReleaseRegistry,
  type ReleaseVerifier,
  runtimeIntegrityProblem,
  verifyReleaseSet,
} from '../update-release.ts';
import { VERSION } from '../version.ts';
import { remedyLocated, serverProduct, writeInstallReceipt } from './servers.ts';

/** What `toolsInstall` tells its caller as it goes, for a progress list: closed words, none of them a value. */
export type ToolsInstallStep = 'checking' | 'verified' | 'installing' | 'launcher';

export interface ToolsInstallDeps {
  /** The registry the release's document is read from: core's CLI hands in npm's (`npmRegistry`), a test its own. */
  registry?: ReleaseRegistry | null | undefined;
  /** Verifies the release's provenance (`verifyReleaseSet`): core's CLI hands in its own, a test its own. */
  verifyRelease?: ReleaseVerifier | undefined;
  /** The platform the launcher is written for: this process's unless a test names another. */
  platform?: NodeJS.Platform | undefined;
  /** Told each step as it starts or ends; never told a value. */
  onStep?: ((step: ToolsInstallStep) => void) | undefined;
}

export interface ToolsInstallResult {
  /** The package and release installed: core, at the release running this command. */
  package: string;
  version: string;
  /** Always true: an install that does not verify writes nothing and is refused. */
  verified: true;
  /** Where the runtime is, and the stable launcher every registration starts. */
  runtime: string;
  launcher: string;
  /** What comes next: registering a client, which is a change approved first. */
  next: string;
}

/** Whether anything is at `path`, a link included, whatever it points at. */
async function there(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

/** The first of a launcher's two files — the launcher, then its pointer — that is there already, or null. */
async function launcherThere(paths: { launcher: string; pointer: string }): Promise<string | null> {
  for (const path of [paths.launcher, paths.pointer]) if (await there(path)) return path;
  return null;
}

/**
 * The release `product` at the release running this command, put here from what verified (`sha512`): fetched by npm
 * unless a runtime of that release is here already, then held to the very tarball that verified — every package of
 * ours in it verifying too — its receipt written, and its stable launcher and pointer. What npm fetched for a runtime
 * that does not hold is removed, and no launcher is written. `refuse` runs again just before the launcher is written.
 *
 * Shared by both installs that put something on this machine for the first time: core's own (`toolsInstall`) and a
 * channel's (`channelInstallChange`). The caller holds the person's update lock and has refused where the launcher or
 * its pointer is there already.
 */
async function placeVerified(
  core: Core,
  context: InstallContext,
  product: McpProduct,
  sha512: string,
  verify: ReleaseVerifier | null,
  step: (step: ToolsInstallStep) => void,
  refuse: () => Promise<void>,
): Promise<{ runtime: string; launcher: string }> {
  const { dataDir } = core.paths;
  const { packageName, version } = product;
  const name = launcherName(packageName);
  const runtime = managedRuntimeDir(dataDir, packageName, version);
  const found = await reusableRuntime(dataDir, packageName, version);
  if (found === null) {
    step('installing');
    await installManagedRuntime(context, product, version).catch(async (error) => {
      await rm(runtime, { recursive: true, force: true }).catch(() => undefined);
      throw await remedyLocated(error, core);
    });
  }
  const problem = await runtimeIntegrityProblem(runtime, packageName, sha512, {
    verify,
    known: new Map([[`${packageName}@${version}`, sha512]]),
  });
  if (problem !== null) {
    if (found === null) await rm(runtime, { recursive: true, force: true }).catch(() => undefined);
    throw new CommsError(
      'BAD_DATA',
      `nothing was installed: ${problem}${found === null ? ', so it was removed' : ''}. No launcher was written`,
      {
        hint: "Agent Comms installs only a runtime whose packages of this suite were all built by this repository's release workflow, as their Sigstore provenance shows. If it happens again, do not install it some other way; report it as SECURITY.md says.",
        details: { package: packageName, version },
      },
    );
  }
  await writeInstallReceipt(runtime, packageName, version, true, 'core');
  await refuse();
  const { launcher } = launcherPaths(dataDir, name);
  await writeLauncher(dataDir, name, nodeProgram(context.env, context.platform ?? process.platform), {
    platform: context.platform,
  });
  try {
    await exchangePointer(dataDir, name, runtime);
  } catch (error) {
    // The launcher this run wrote, `refuse` having just found none, goes with it: left alone, it would read as
    // installed — to the app, and to the next install, which would refuse as "already there" — with nothing to start.
    await rm(launcher, { force: true }).catch(() => undefined);
    throw error;
  }
  step('launcher');
  return { runtime, launcher };
}

/** `packageName@version` verified as built by this repository's release workflow, or refused before anything is fetched. */
async function verifiedRelease(
  deps: ToolsInstallDeps,
  packageName: string,
  version: string,
  why: string,
): Promise<VerifiedProvenance> {
  const verified = (
    await verifyReleaseSet(
      { registry: deps.registry ?? null, verify: deps.verifyRelease ?? null, why },
      new Map([[packageName, version]]),
      'install',
    )
  ).get(packageName);
  if (verified === undefined) {
    throw new CommsError('UNEXPECTED', `nothing was installed: ${packageName}@${version} was not verified`);
  }
  return verified;
}

/**
 * Agent Comms' tools on this machine for the first time (`agentcomms install`; screens rework design 2026-11-16 §9,
 * desktop design DA4): core's runtime at the release running this command, fetched and verified exactly as a first
 * `mcp install` verifies one (`serverInstallChange`'s `verifiedRuntime`), its install receipt, and core's stable
 * launcher and pointer. It registers no client, writes no CLI shim, and changes no config.
 *
 * It asks nobody, because it creates the first install and changes nothing that exists: it is refused, writing nothing,
 * wherever core's launcher or its pointer is there already — pointing one somewhere else is an update, which is
 * approved first. What it writes starts nothing until a client is registered, and registering one is `mcp install`,
 * approved as ever. A release that does not verify, or a runtime npm leaves that is not the tarball that verified,
 * writes nothing: what npm fetched is removed, and no launcher is written.
 */
export async function toolsInstall(
  core: Core,
  env: NodeJS.ProcessEnv,
  deps: ToolsInstallDeps = {},
): Promise<ToolsInstallResult> {
  const { dataDir, stateDir } = core.paths;
  const packageName = serverFacts('core').packageName;
  const paths = launcherPaths(dataDir, launcherName(packageName));
  const refuseIfThere = async (): Promise<void> => {
    const path = await launcherThere(paths);
    if (path !== null) {
      throw new CommsError(
        'CONFIG',
        `nothing was installed: Agent Comms' tools are on this machine already (${path} is there), and changing them is an update, which is approved first`,
        {
          hint: 'Run `update` to bring them to the latest release, or `mcp install --client <client>` to add them to a client.',
        },
      );
    }
  };
  await refuseIfThere();
  const context: InstallContext = {
    env,
    core,
    ...(deps.platform === undefined ? {} : { platform: deps.platform }),
  };
  const step = deps.onStep ?? (() => undefined);
  return withPersonUpdateLock(
    stateDir,
    async () => {
      // Again under the lock: an update or another install may have written them since.
      await refuseIfThere();
      const product = await serverProduct('core', 'managed', VERSION);
      const { version } = product;
      step('checking');
      const verified = await verifiedRelease(
        deps,
        packageName,
        version,
        "nothing here can verify provenance: run core's own `install`",
      );
      step('verified');
      const placed = await placeVerified(
        core,
        context,
        product,
        verified.sha512,
        deps.verifyRelease ?? null,
        step,
        refuseIfThere,
      );
      await core.audit.append({
        inboxId: '',
        operation: 'tools.install',
        outcome: 'ok',
        surface: 'cli',
        reason: `${packageName}@${version}, verified, into ${placed.runtime}; launcher ${placed.launcher}`,
      });
      return {
        package: packageName,
        version,
        verified: true,
        runtime: placed.runtime,
        launcher: placed.launcher,
        next: 'Nothing is registered with any client yet: `mcp install --client <client>` adds them to one, approved first.',
      };
    },
    'install',
  );
}

// ── One channel, on a machine that has Agent Comms' tools already ──────────────────────────────────────────────

/**
 * The channels `channel install` puts on this machine: every channel this release declares (the `"agentcomms"` field
 * of each package's `package.json`, through core's snapshot), but core, whose own first install is `install`.
 */
export const INSTALLABLE_CHANNELS: readonly Channel[] = Object.freeze(CHANNELS.filter((channel) => channel !== 'core'));

export interface ChannelInstallRequest {
  /** The channel's word: `gmail`, `slack`, `resend`, … — one of `INSTALLABLE_CHANNELS`. */
  readonly channel: string;
}

export interface ChannelInstallResult {
  channel: Channel;
  /** The package and release installed: the channel's, at the release of the core running this. */
  package: string;
  version: string;
  /** Always true: an install that does not verify writes nothing and is refused. */
  verified: true;
  runtime: string;
  launcher: string;
  /** What comes next: registering it with an agent app, which is a change approved first. */
  next: string;
}

/**
 * One channel's runtime and launcher on this machine (`agentcomms channel install <channel>`, `comms_channel_install`;
 * the desktop app's Add an account, board `add-account.html`, `#resend-install`): the channel's package at the release
 * of the core running this, fetched and verified exactly as `install` and a first `mcp install` verify one, its receipt,
 * and its stable launcher and pointer. It registers it with no agent app, writes no CLI shim, and changes no config.
 *
 * **Its class (parity design §3.1): a change approved first, every time.** Unlike core's first `install`, which runs
 * before Agent Comms is here and asks nobody, this one fetches code and puts a program on the person's machine that the
 * Agent Comms app and any later registration start, on a machine that has Agent Comms already: so it is prepared, its
 * preview shown, and applied only once approved — under the defaults' change policy, `chat` in the conversation,
 * `confirm` at the person's terminal, `--app-approval` in the Agent Comms app on a Mac. The two share every step that
 * writes (`placeVerified`), so one cannot verify less than the other; only what is asked first differs.
 *
 * The release is verified before the preview and again at the claim, which plans again; the runtime npm leaves must
 * then hold the very tarball that verified. Refused, writing nothing: a word that is not a declared channel (or is
 * core); a channel whose launcher or pointer is there already — changing it is an update; a release that does not
 * verify; and a claim that finds the runtime there when the preview said it would be fetched, or the other way round.
 */
export function channelInstallChange(
  core: Core,
  env: NodeJS.ProcessEnv,
  request: ChannelInstallRequest,
  deps: ToolsInstallDeps & { readonly surface: ChangeSurface },
): GatedChange<ChannelInstallResult> {
  const channel = request.channel;
  if (channel === 'core') {
    throw new CommsError('USAGE', 'core is not installed as a channel: its first install is `install`', {
      hint: `A channel is one of: ${INSTALLABLE_CHANNELS.join(', ')}.`,
    });
  }
  if (typeof channel !== 'string' || !INSTALLABLE_CHANNELS.includes(channel)) {
    throw new CommsError(
      'USAGE',
      `${JSON.stringify(String(channel)).slice(0, 80)} is not a channel this release declares`,
      {
        hint: `A channel is one of: ${INSTALLABLE_CHANNELS.join(', ')}.`,
      },
    );
  }
  const { dataDir, stateDir } = core.paths;
  const { packageName } = serverFacts(channel);
  const label = serverLabel(channel);
  const paths = launcherPaths(dataDir, launcherName(packageName));
  const context: InstallContext = {
    env,
    core,
    ...(deps.platform === undefined ? {} : { platform: deps.platform }),
  };
  const refuseIfThere = async (): Promise<void> => {
    const path = await launcherThere(paths);
    if (path !== null) {
      throw new CommsError(
        'CONFIG',
        `nothing was installed: ${label} is on this machine already (${path} is there), and changing it is an update, which is approved first`,
        { hint: 'Run `update` to bring it to the latest release.', details: { channel, reason: 'CHANNEL_INSTALLED' } },
      );
    }
  };
  /** What the plan found, for the apply to hold the install to. */
  let planned: { product: McpProduct; verified: VerifiedProvenance; fetches: boolean } | undefined;
  return {
    plan: async (config) => {
      await refuseIfThere();
      const product = await serverProduct(channel, 'managed', VERSION);
      const { version } = product;
      const verified = await verifiedRelease(
        deps,
        packageName,
        version,
        "nothing here can verify provenance: run core's own `channel install`",
      );
      const runtime = managedRuntimeDir(dataDir, packageName, version);
      const fetches = (await reusableRuntime(dataDir, packageName, version)) === null;
      planned = { product, verified, fetches };
      return {
        before: config,
        after: config,
        summary: `Install ${label} on this machine`,
        // What approving does: never empty, so every install is approved first (`gatedChange`).
        effects: [
          fetches
            ? `installs ${packageName}@${version} from npm into ${runtime}, running no package's script`
            : `uses ${packageName}@${version} already in ${runtime}, once it is shown to be the release that verified`,
          `writes ${label}'s launcher at ${paths.launcher}, which the Agent Comms app and a later registration start`,
          'registers it with no agent app: `mcp install` adds it to one, approved first',
          `${verified.package}@${verified.version} was verified before this preview: built by ${BUILT_BY}`,
        ],
      };
    },
    apply: async () => {
      if (planned === undefined) throw new CommsError('UNEXPECTED', 'the install was applied before it was planned');
      const done = planned;
      const { version } = done.product;
      return withPersonUpdateLock(
        stateDir,
        async () => {
          // Again under the lock: an update or another install may have written them since.
          await refuseIfThere();
          if (((await reusableRuntime(dataDir, packageName, version)) === null) !== done.fetches) {
            throw new CommsError(
              'CONFIG',
              `nothing was installed: ${managedRuntimeDir(dataDir, packageName, version)} changed between the preview and now`,
              { hint: 'Prepare the install again: it is planned afresh from what is there now, and asked again.' },
            );
          }
          const placed = await placeVerified(
            core,
            context,
            done.product,
            done.verified.sha512,
            deps.verifyRelease ?? null,
            deps.onStep ?? (() => undefined),
            refuseIfThere,
          );
          await core.audit.append({
            inboxId: '',
            operation: 'channel.install',
            outcome: 'ok',
            surface: deps.surface,
            reason: `${channel}: ${packageName}@${version}, verified, into ${placed.runtime}; launcher ${placed.launcher}`,
          });
          return {
            channel,
            package: packageName,
            version,
            verified: true as const,
            runtime: placed.runtime,
            launcher: placed.launcher,
            next: `${label} is registered with no agent app yet: \`mcp install --client <client> --server <channel>\` adds it to one, approved first.`,
          };
        },
        'install',
      );
    },
  };
}
