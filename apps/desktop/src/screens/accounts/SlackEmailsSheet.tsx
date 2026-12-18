/**
 * Emails from a Slack workspace (discover people design §4; board `people-discover.html`, `#signin`, `#signin-org`,
 * `#signin-wait`, `#slack-account`): Slack gives an app people's email addresses only with `users:read.email`, which a
 * workspace signed in before the manifest asked for it doesn't have yet. The sheet takes it in the fewest steps.
 *
 * - **The person's own app, two steps.** Update the app: Open its page copies the app's new manifest (`manifest
 *   --workspace <name>`) and opens that app's own manifest page on api.slack.com, and nothing else; the person pastes,
 *   saves, and presses Done. Then Sign in again, as the account's own Sign in again runs it (`sign-in.ts`).
 * - **An organisation's app, one step:** Sign in again. Its admin adds the permission once, for everyone.
 *
 * Waiting for Slack shows until the finish. A finish without emails goes back to step 1, or says the organisation's app
 * doesn't ask yet; one with them closes the sheet. No approval here: the same mode signs in again at once, and Slack's own
 * consent screen is where the person allows it (§4, §12).
 */
import { Button, Dialog, useToast } from '@cueplusplus/ui';
import { Check } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import type { WorkspaceView } from '../../cli-types.ts';
import { InfoPopover } from '../../components/InfoPopover.tsx';
import { StatusMark } from '../../components/ListItems.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { errorMessage } from '../../ipc.ts';
import { runSignIn } from '../../sign-in.ts';

export const EMAILS_COPY = {
  title: (name: string) => `Emails from ${name} Slack`,
  about: 'About emails',
  term: 'Emails from Slack',
  info: (organisation: boolean, name: string) => [
    'Slack gives an app people’s email addresses only with this permission. With them, Slack people join the same people from mail and Linear by themselves.',
    organisation
      ? `${name}’s organisation app asks for it. Slack shows you the permission before you allow it.`
      : 'Open its page copies the app’s new settings: paste them there and save. Then Slack shows you the permission before you allow it.',
    ...(organisation ? [] : ['At a terminal, app update with a configuration token does the first step instead.']),
  ],
  updateApp: 'Update the app',
  openPage: 'Open its page',
  done: 'Done',
  signInAgain: 'Sign in again',
  signIn: 'Sign in…',
  waiting: 'Waiting for Slack',
  cancel: 'Cancel',
  copied: 'The app’s settings are copied. Paste them on its page and save.',
  noPage: 'Its app’s page isn’t known here.',
  noEmailsYet: 'Slack gave no emails yet.',
  orgNotYet: (name: string) => `${name}’s organisation app doesn’t ask for emails yet.`,
  expired: 'The sign-in link expired.',
  emailsOn: (name: string) => `Emails on for ${name} Slack.`,
  // The account page's row (board `#slack-account`).
  emails: 'Emails',
  on: 'On',
  off: 'Off',
  signInAgainOpen: 'Sign in again…',
} as const;

/** The one page Open its page opens: the workspace's own app's manifest, on api.slack.com, by an app id that fits. */
const MANIFEST_PAGE = /^https:\/\/api\.slack\.com\/apps\/A[A-Z0-9]{2,20}\/app-manifest$/;

/** Whether `url` is that page, and nothing else. */
export function isManifestPage(url: unknown): url is string {
  return typeof url === 'string' && MANIFEST_PAGE.test(url);
}

/** The workspace the sheet is for: its account name, its name, the kind of app it signs in through, and its mode. */
export interface EmailsWorkspace {
  readonly alias: string;
  readonly name: string;
  readonly organisation: boolean;
  readonly mode: 'read' | 'send';
}

/** A workspace as `workspace list` gives it, as the sheet takes it. */
export function emailsWorkspace(view: WorkspaceView): EmailsWorkspace {
  return {
    alias: view.alias,
    name: view.workspaceName ?? view.alias,
    organisation: view.organisation !== undefined && view.organisation !== '',
    mode: view.mode === 'send' ? 'send' : 'read',
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** One step of the sheet, numbered, with what it offers at its end. */
function Step({
  n,
  title,
  done = false,
  off = false,
  children,
}: {
  n: number;
  title: string;
  done?: boolean;
  off?: boolean;
  children: ReactNode;
}) {
  return (
    <li
      data-step={n}
      data-done={done ? '' : undefined}
      className="flex min-w-0 items-center gap-(--cue-space-3) border-border border-t py-(--cue-space-3) first:border-t-0"
    >
      <span
        aria-hidden="true"
        className={`flex size-6 shrink-0 items-center justify-center rounded-full font-semibold text-(length:--cue-text-label) ${done ? 'bg-(--cue-ok-soft) text-ok' : 'bg-surface-2 text-fg-muted'}`}
      >
        {done ? <Check className="size-3.5" /> : n}
      </span>
      <span className={`min-w-0 flex-1 font-medium ${off ? 'text-fg-subtle' : 'text-fg'}`}>{title}</span>
      <span className="flex shrink-0 items-center gap-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted">
        {children}
      </span>
    </li>
  );
}

/**
 * The sheet. `onEmails` is told once a finish says the workspace gives emails: the caller closes it and says so.
 */
export function SlackEmailsSheet({
  workspace,
  onClose,
  onEmails,
}: {
  workspace: EmailsWorkspace;
  onClose: () => void;
  onEmails: () => void;
}) {
  const bridge = useBridge();
  const [updated, setUpdated] = useState(false);
  const [opening, setOpening] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const stop = useRef<AbortController | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      stop.current?.abort();
    };
  }, []);
  const own = !workspace.organisation;

  // Open its page: the app's new manifest, copied; then that app's own manifest page, and no other.
  const openPage = async () => {
    setOpening(true);
    setProblem(null);
    setSaid(null);
    try {
      const result = await bridge.cli({ kind: 'slackManifest', workspace: workspace.alias, mode: workspace.mode });
      if (!alive.current) return;
      if (result.status !== 'ok' || !isRecord(result.data) || !isRecord(result.data.manifest)) {
        setProblem(result.status === 'failed' ? result.message : EMAILS_COPY.noPage);
        return;
      }
      await bridge.copyText(JSON.stringify(result.data.manifest, null, 2));
      const page = result.data.manifestUrl;
      if (isManifestPage(page)) {
        await bridge.openLink(page);
        setSaid(EMAILS_COPY.copied);
      } else {
        setProblem(EMAILS_COPY.noPage);
      }
    } catch (error) {
      if (alive.current) setProblem(errorMessage(error));
    } finally {
      if (alive.current) setOpening(false);
    }
  };

  const signIn = async () => {
    const controller = new AbortController();
    stop.current = controller;
    setWaiting(true);
    setProblem(null);
    setSaid(null);
    const outcome = await runSignIn(
      bridge,
      { channel: 'slack', account: workspace.alias, again: true, mode: workspace.mode },
      { signal: controller.signal },
    );
    if (!alive.current || controller.signal.aborted) return;
    setWaiting(false);
    if (outcome.state === 'signed-in') {
      const account = isRecord(outcome.account) ? outcome.account : {};
      if (account.emails === true) {
        onEmails();
        return;
      }
      // No emails: the own app goes back to step 1; the organisation's says its app doesn't ask yet.
      const organisation = account.emailsReason === 'ORGANISATION_APP' || (account.emailsReason === undefined && !own);
      if (organisation) setProblem(EMAILS_COPY.orgNotYet(workspace.name));
      else {
        setUpdated(false);
        setProblem(EMAILS_COPY.noEmailsYet);
      }
      return;
    }
    if (outcome.state === 'ended') {
      if (outcome.why === 'expired') setProblem(EMAILS_COPY.expired);
      return;
    }
    if (outcome.state === 'failed') setProblem(outcome.message);
    if (outcome.state === 'approval') setProblem(outcome.preview);
  };

  const cancel = () => {
    stop.current?.abort();
    onClose();
  };

  const signInButton = (
    <Button
      size="sm"
      variant="primary"
      data-slot="emails-sign-in"
      loading={waiting}
      disabled={own && !updated && !waiting}
      onClick={() => void signIn()}
    >
      {waiting ? EMAILS_COPY.waiting : EMAILS_COPY.signIn}
    </Button>
  );

  return (
    <Dialog.Root
      open
      // Escape and a click outside leave it only while it isn't waiting for Slack; Cancel stops the wait.
      onOpenChange={(next: boolean) => (next || waiting ? undefined : onClose())}
    >
      <Dialog.Content data-slot="emails-sheet" className="flex max-w-md flex-col gap-(--cue-space-3)">
        <div className="flex items-center gap-(--cue-space-2)">
          <Dialog.Title>
            <UntrustedText text={EMAILS_COPY.title(workspace.name)} />
          </Dialog.Title>
          <InfoPopover
            term={EMAILS_COPY.term}
            label={EMAILS_COPY.about}
            sentences={EMAILS_COPY.info(workspace.organisation, workspace.name)}
          />
        </div>
        <ol
          className="m-0 flex list-none flex-col p-0"
          data-slot="emails-steps"
          data-app={own ? 'own' : 'organisation'}
        >
          {own ? (
            <>
              <Step n={1} title={EMAILS_COPY.updateApp} done={updated}>
                {updated ? (
                  EMAILS_COPY.done
                ) : (
                  <>
                    <Button size="sm" variant="secondary" loading={opening} onClick={() => void openPage()}>
                      {EMAILS_COPY.openPage}
                    </Button>
                    <Button size="sm" variant="secondary" disabled={opening} onClick={() => setUpdated(true)}>
                      {EMAILS_COPY.done}
                    </Button>
                  </>
                )}
              </Step>
              <Step n={2} title={EMAILS_COPY.signInAgain} off={!updated}>
                {signInButton}
              </Step>
            </>
          ) : (
            <Step n={1} title={EMAILS_COPY.signInAgain}>
              {signInButton}
            </Step>
          )}
        </ol>
        {said === null ? null : (
          <p role="status" data-slot="emails-said" className="m-0 text-(length:--cue-text-ui) text-fg-muted">
            {said}
          </p>
        )}
        {problem === null ? null : (
          <p role="alert" data-slot="emails-problem" className="m-0 text-(length:--cue-text-ui) text-danger">
            <UntrustedText text={problem} />
          </p>
        )}
        <Dialog.Footer>
          <Button variant="secondary" onClick={cancel}>
            {EMAILS_COPY.cancel}
          </Button>
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
  );
}

/**
 * The Slack account's Emails row (board `#slack-account`): On, or Off with Sign in again…, which opens the sheet. Once
 * a finish says emails are on, the row reads On and a toast says so.
 */
export function EmailsFact({ workspace }: { workspace: WorkspaceView }) {
  const toast = useToast();
  const [on, setOn] = useState(workspace.emails === true);
  const [sheet, setSheet] = useState(false);
  const shown = emailsWorkspace(workspace);
  if (on)
    return (
      <span data-slot="emails-fact" data-on="">
        {EMAILS_COPY.on}
      </span>
    );
  return (
    <span data-slot="emails-fact" className="flex flex-wrap items-center gap-(--cue-space-3)">
      <StatusMark tone="warn">{EMAILS_COPY.off}</StatusMark>
      <Button size="sm" variant="ghost" className="text-accent" onClick={() => setSheet(true)}>
        {EMAILS_COPY.signInAgainOpen}
      </Button>
      {sheet ? (
        <SlackEmailsSheet
          workspace={shown}
          onClose={() => setSheet(false)}
          onEmails={() => {
            setSheet(false);
            setOn(true);
            toast.add({ title: EMAILS_COPY.emailsOn(shown.name), tone: 'ok', timeout: 3000 });
          }}
        />
      ) : null}
    </span>
  );
}
