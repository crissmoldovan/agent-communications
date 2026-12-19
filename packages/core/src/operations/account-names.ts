import {
  type AccountNameKind,
  type AccountNameV1,
  accountIdentityProblem,
  accountLabelProblem,
  accountNameIdProblem,
  accountNameKindProblem,
  accountNameOf,
  readAccountNames,
  withAccountName,
} from '../account-names.ts';
import type { ChangeSurface } from '../changes.ts';
import type { Core } from '../core.ts';
import { CommsError } from '../errors.ts';
import { refusePersonOnly } from '../person-only.ts';

/**
 * Accounts named by who they are (design 2026-11-10-account-names §4): `agentcomms account name …` and `account names`.
 * Both are the person's, and only theirs (A4): a shown name labels an account in previews and approvals, so an agent
 * changing one could mislead the person reading them, exactly as with a workspace's label. So neither has a tool, and
 * both are refused inside an MCP server's process and under an agent's marker. Naming one also asks the CLI's check
 * that a person is there, as `workspace label` does; reading them asks only the markers, so the app's list stays cheap.
 *
 * A name is kept with the identity it was given for (A3), which the app compares with what the channel says now. The
 * audit line says which account, and never the name or the identity: an identity can be an email.
 */

export interface AccountNameOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly surface: ChangeSurface;
  /**
   * The CLI's check that a person is there: an interactive terminal, or the app by its running code
   * (`assertPersonOrigin`). Beyond the markers, which can be cleared. No MCP tool reaches an act that asks it.
   */
  readonly attest?: ((what: string) => Promise<void>) | undefined;
}

/** What `account name` did: the name the account shows now, or null after `--reset`, when its default shows again. */
export interface AccountNameResultV1 {
  kind: AccountNameKind;
  id: string;
  label: string | null;
  identity?: string;
}

/** Every name the person gave an account, by kind and then by id. */
export interface AccountNamesResultV1 {
  names: AccountNameV1[];
}

const PERSON_ONLY_HINT = 'Ask the person to do it in the Agent Comms app, or in their own terminal.';

/** The kind and the id a call names, checked, or a refusal in the words of what is wrong. */
function accountOf(kind: string, id: string): { kind: AccountNameKind; id: string } {
  const kindProblem = accountNameKindProblem(kind);
  if (kindProblem !== null) throw new CommsError('USAGE', kindProblem);
  const idProblem = accountNameIdProblem(id);
  if (idProblem !== null) throw new CommsError('USAGE', idProblem);
  return { kind: kind as AccountNameKind, id };
}

/**
 * Names an account for the person's screens, with the identity it is named for, or with `reset` takes the name away so
 * its default — its identity — shows again. Its name for agents never changes. Applies at once: it changes nothing anything
 * may do.
 */
export async function accountName(
  core: Core,
  request: {
    readonly kind: string;
    readonly id: string;
    readonly label?: string | undefined;
    readonly identity?: string | undefined;
    readonly reset?: boolean | undefined;
  },
  options: AccountNameOptions,
): Promise<AccountNameResultV1> {
  const what = request.reset === true ? 'take away the name of an account' : 'name an account';
  refusePersonOnly(options.env, what, PERSON_ONLY_HINT);
  const { kind, id } = accountOf(request.kind, request.id);
  if (request.reset === true) {
    if (request.label !== undefined || request.identity !== undefined) {
      throw new CommsError('USAGE', '--reset takes the name away, so it takes no name and no --identity');
    }
  } else {
    if (request.label === undefined) throw new CommsError('USAGE', 'a name is needed, or --reset to take it away');
    const labelProblem = accountLabelProblem(request.label);
    if (labelProblem !== null) throw new CommsError('USAGE', labelProblem);
    if (request.identity !== undefined) {
      const identityProblem = accountIdentityProblem(request.identity);
      if (identityProblem !== null) throw new CommsError('USAGE', identityProblem);
    }
  }
  await options.attest?.(what);
  const name = request.reset === true ? null : { label: request.label as string, identity: request.identity };
  // Taking away a name that is not there writes nothing, and leaves the file's bytes alone.
  if (name === null && accountNameOf(await core.config.load(), kind, id) === undefined)
    return { kind, id, label: null };
  const written = await core.config.update((current) => withAccountName(current, kind, id, name));
  await core.audit.append({
    inboxId: '',
    operation: name === null ? 'account.name.reset' : 'account.name',
    outcome: 'ok',
    surface: options.surface,
    reason: `${kind} ${id}`,
  });
  if (name === null) return { kind, id, label: null };
  const kept = accountNameOf(written, kind, id);
  return {
    kind,
    id,
    label: kept?.label ?? name.label.trim(),
    ...(kept?.identity === undefined ? {} : { identity: kept.identity }),
  };
}

/** Every name the person gave an account. Only reads, and still the person's: an identity can be an email. */
export async function accountNames(
  core: Core,
  options: Pick<AccountNameOptions, 'env'>,
): Promise<AccountNamesResultV1> {
  refusePersonOnly(options.env, 'read the names given to accounts', PERSON_ONLY_HINT);
  return { names: readAccountNames(await core.config.load()) };
}
