/**
 * Signing in from the app (screens rework design 2026-11-16 §9; desktop design DA17): what each journey, step and page
 * that signs an account in runs, so none of them opens Terminal on a Mac.
 *
 * - **Gmail and Slack** run their channel's two-step sign-in (`runSignIn`): the start, the sign-in page the start
 *   printed, opened once in the browser, then the finish, asked again until the browser comes back. A start that widens
 *   what the account may do comes back as an approval: the one approve card shows it, and Approve starts it again with
 *   the approval the app prepared. Stop, or leaving, stops the waiting.
 * - **Claude and Codex** run their program's own sign-in in the background (`aiSignIn`), with no terminal, for at most
 *   twenty minutes; Stop, or leaving, ends it. What it came to is then read again from the program, never taken from
 *   the run. A sign-in that ended without signing in offers Sign in… in Terminal, for one that asks a question there.
 *
 * Off macOS each is refused, so the same press opens the sign-in in Terminal, as before (DA8).
 */
import { Button } from '@cueplusplus/ui';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { ApproveCard } from '../../components/ApproveCard.tsx';
import { setupsAtTerminal } from '../../components/DoInTerminal.tsx';
import { JourneyWaiting } from '../../components/JourneyParts.tsx';
import { TerminalResult } from '../../components/TerminalResult.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { errorMessage, type SignInChannel, type SubscriptionId, type TerminalOutcome } from '../../ipc.ts';
import { runSignIn, type SignInRequest } from '../../sign-in.ts';

export const SIGN_IN_HERE_COPY = {
  opening: 'Opening the sign-in page…',
  browser: 'Finish signing in in your browser',
  browserSub: 'This goes on by itself when you’re done.',
  stop: 'Stop',
  ended: 'The sign-in ended before it was finished.',
  tryAgain: 'Try again',
  atTerminal: 'Sign in… in Terminal',
  widens: {
    gmail: (account: string) => `more access for ${account}`,
    slack: (account: string) => `posting from ${account}`,
  },
  approve: 'Approve and sign in',
  aiBrowser: (name: string) => `Finish signing in to ${name} in your browser`,
  aiEnded: (name: string) => `${name}’s sign-in ended without signing in.`,
  aiTimedOut: 'It was stopped after 20 minutes.',
  checking: 'Checking it’s signed in…',
} as const;

/** Where a sign-in stands, as the step showing it draws it. */
export type SignInHere =
  | { at: 'idle' }
  /** Off macOS: Terminal is being opened with the sign-in. */
  | { at: 'opening-terminal' }
  | { at: 'opening' }
  | { at: 'browser' }
  | { at: 'approval'; approvalId: string; preview: string }
  | { at: 'signed-in' }
  | { at: 'ended' }
  | { at: 'failed'; words: string }
  | { at: 'terminal'; opened: TerminalOutcome };

/** Whether a sign-in is under way: opening its page, or waiting for the browser. */
export const signingIn = (here: SignInHere): boolean =>
  here.at === 'opening' || here.at === 'browser' || here.at === 'opening-terminal';

/** A refusal or a failure's own words, with its hint. */
const wordsOf = (failure: { message: string; hint: string | null }): string =>
  [failure.message, failure.hint].filter(Boolean).join(' ');

/**
 * Gmail's or Slack's sign-in, run by the app. `onSignedIn` is told once the channel has the account, to read its list
 * again; `onTerminal` once a sign-in opened in Terminal instead, off macOS, for the step to watch for it as before.
 */
export function useSignInHere({ onSignedIn, onTerminal }: { onSignedIn?: () => void; onTerminal?: () => void } = {}) {
  const bridge = useBridge();
  const [here, setHere] = useState<SignInHere>({ at: 'idle' });
  const asked = useRef<SignInRequest | null>(null);
  const waiting = useRef<AbortController | null>(null);
  const told = useRef({ onSignedIn, onTerminal });
  useEffect(() => {
    told.current = { onSignedIn, onTerminal };
  });
  // Leaving stops the waiting: the channel's listener then lets the sign-in end by itself.
  useEffect(() => () => waiting.current?.abort(), []);

  const start = async (request: SignInRequest) => {
    waiting.current?.abort();
    asked.current = request;
    if (setupsAtTerminal()) {
      setHere({ at: 'opening-terminal' });
      try {
        const opened = await bridge.openInTerminal({
          kind: 'signIn',
          product: request.channel,
          account: request.account,
          again: request.again,
        });
        setHere({ at: 'terminal', opened });
        told.current.onTerminal?.();
      } catch (error) {
        setHere({ at: 'failed', words: errorMessage(error) });
      }
      return;
    }
    const controller = new AbortController();
    waiting.current = controller;
    setHere({ at: 'opening' });
    const outcome = await runSignIn(bridge, request, {
      signal: controller.signal,
      onLink: () => {
        if (!controller.signal.aborted) setHere({ at: 'browser' });
      },
    });
    // Stopped, or another start since: what this one came to is nobody's now.
    if (waiting.current !== controller || controller.signal.aborted) return;
    waiting.current = null;
    switch (outcome.state) {
      case 'signed-in':
        setHere({ at: 'signed-in' });
        told.current.onSignedIn?.();
        return;
      case 'approval':
        setHere({ at: 'approval', approvalId: outcome.approvalId, preview: outcome.preview });
        return;
      case 'ended':
        setHere({ at: 'ended' });
        return;
      case 'failed':
        setHere({ at: 'failed', words: wordsOf(outcome) });
    }
  };

  const stop = () => {
    waiting.current?.abort();
    waiting.current = null;
    setHere({ at: 'idle' });
  };

  /** Try again: the same sign-in, from its start, with no approval carried over. */
  const again = () => {
    if (asked.current === null) return;
    const { appApproval: _carried, ...request } = asked.current;
    void start(request);
  };

  const approve = () => {
    if (here.at !== 'approval' || asked.current === null) return;
    void start({ ...asked.current, appApproval: here.approvalId });
  };

  /** Cancel on the card: the approval the app prepared is taken back, and nothing starts. */
  const cancel = () => {
    if (here.at === 'approval') bridge.revokePreview(here.approvalId).catch(() => undefined);
    setHere({ at: 'idle' });
  };

  return { here, start, stop, again, approve, cancel, channelOf: () => asked.current?.channel ?? null };
}

/**
 * What a Gmail or Slack sign-in shows while it runs and after: the wait with Stop, the approve card for a start that
 * widens, what ended it with Try again, or Terminal's answer off macOS. Nothing while it is idle or signed in: the step
 * says that in its own words.
 */
export function SignInHereView({
  sign,
  account,
  channel,
  terminal,
}: {
  sign: ReturnType<typeof useSignInHere>;
  account: string;
  channel: SignInChannel;
  /** What the step shows while a sign-in opened in Terminal is watched for. */
  terminal?: ReactNode;
}) {
  const { here } = sign;
  switch (here.at) {
    case 'idle':
    case 'signed-in':
    case 'opening-terminal':
      return null;
    case 'opening':
    case 'browser':
      return (
        <JourneyWaiting
          title={here.at === 'opening' ? SIGN_IN_HERE_COPY.opening : SIGN_IN_HERE_COPY.browser}
          sub={here.at === 'browser' ? SIGN_IN_HERE_COPY.browserSub : undefined}
        >
          <span>
            <Button size="sm" variant="ghost" onClick={sign.stop}>
              {SIGN_IN_HERE_COPY.stop}
            </Button>
          </span>
        </JourneyWaiting>
      );
    case 'approval':
      return (
        <ApproveCard
          what={SIGN_IN_HERE_COPY.widens[channel](account)}
          exact={<UntrustedText text={here.preview} />}
          approveLabel={SIGN_IN_HERE_COPY.approve}
          onCancel={sign.cancel}
          onApprove={sign.approve}
        />
      );
    case 'ended':
    case 'failed':
      return (
        <div className="flex flex-col items-start gap-(--cue-space-2)">
          <p role="alert" className="m-0 text-danger">
            <UntrustedText text={here.at === 'ended' ? SIGN_IN_HERE_COPY.ended : here.words} />
          </p>
          <Button size="sm" variant="secondary" onClick={sign.again}>
            {SIGN_IN_HERE_COPY.tryAgain}
          </Button>
        </div>
      );
    case 'terminal':
      return (
        <>
          {terminal}
          <TerminalResult outcome={here.opened} />
        </>
      );
  }
}

/** Where a Claude or Codex sign-in stands. */
export type AiSignInHere =
  | { at: 'idle' }
  | { at: 'running'; id: string }
  /** The run says it signed in: the program is being asked again, which is what says so. */
  | { at: 'checking' }
  | { at: 'signed-in' }
  | { at: 'failed'; words: string }
  | { at: 'terminal'; opened: TerminalOutcome };

/**
 * Claude's or Codex's sign-in in the background. `onSignedIn` is told once the run says it ended signed in, to ask the
 * program again (`ai list --check`), and the sign-in says it is checking until that answers; `onTerminal` is told once
 * it opened in Terminal instead.
 */
export function useAiSignInHere({
  name,
  onSignedIn,
  onTerminal,
}: {
  /** Its name, for the words: Claude, Codex. */
  name: string;
  onSignedIn?: () => Promise<unknown> | undefined;
  onTerminal?: () => void;
}) {
  const bridge = useBridge();
  const [here, setHere] = useState<AiSignInHere>({ at: 'idle' });
  const asked = useRef<SubscriptionId | null>(null);
  const running = useRef<string | null>(null);
  const told = useRef({ onSignedIn, onTerminal });
  useEffect(() => {
    told.current = { onSignedIn, onTerminal };
  });
  // Leaving ends the run, as Stop does.
  useEffect(
    () => () => {
      if (running.current !== null) bridge.aiSignInStop(running.current).catch(() => undefined);
    },
    [bridge],
  );

  const inTerminal = async (account: SubscriptionId) => {
    asked.current = account;
    try {
      const opened = await bridge.openInTerminal({ kind: 'aiSignIn', account });
      setHere({ at: 'terminal', opened });
      told.current.onTerminal?.();
    } catch (error) {
      setHere({ at: 'failed', words: errorMessage(error) });
    }
  };

  const start = async (account: SubscriptionId) => {
    if (setupsAtTerminal()) {
      await inTerminal(account);
      return;
    }
    asked.current = account;
    let run: ReturnType<typeof bridge.aiSignIn>;
    try {
      run = bridge.aiSignIn(account);
    } catch (error) {
      setHere({ at: 'failed', words: errorMessage(error) });
      return;
    }
    running.current = run.id;
    setHere({ at: 'running', id: run.id });
    try {
      const came = await run.outcome;
      if (running.current !== run.id) return;
      running.current = null;
      if (came.outcome === 'signedIn') {
        setHere({ at: 'checking' });
        await Promise.resolve(told.current.onSignedIn?.()).catch(() => undefined);
        setHere({ at: 'signed-in' });
      } else if (came.outcome === 'stopped') setHere({ at: 'idle' });
      else
        setHere({
          at: 'failed',
          words:
            came.outcome === 'timedOut'
              ? `${SIGN_IN_HERE_COPY.aiEnded(name)} ${SIGN_IN_HERE_COPY.aiTimedOut}`
              : SIGN_IN_HERE_COPY.aiEnded(name),
        });
    } catch (error) {
      if (running.current !== run.id) return;
      running.current = null;
      setHere({ at: 'failed', words: errorMessage(error) });
    }
  };

  const stop = () => {
    const id = running.current;
    running.current = null;
    setHere({ at: 'idle' });
    if (id !== null) bridge.aiSignInStop(id).catch(() => undefined);
  };

  return {
    here,
    start,
    stop,
    again: () => {
      if (asked.current !== null) void start(asked.current);
    },
    atTerminal: () => {
      if (asked.current !== null) void inTerminal(asked.current);
    },
  };
}

/**
 * What a Claude or Codex sign-in shows: the wait with Stop; what ended it, with Try again and Sign in… in Terminal; or
 * Terminal's answer. Nothing while idle or signed in.
 */
export function AiSignInHereView({
  sign,
  name,
  terminal,
}: {
  sign: ReturnType<typeof useAiSignInHere>;
  name: string;
  terminal?: ReactNode;
}) {
  const { here } = sign;
  switch (here.at) {
    case 'idle':
    case 'signed-in':
      return null;
    case 'checking':
      return <JourneyWaiting title={SIGN_IN_HERE_COPY.checking} />;
    case 'running':
      return (
        <JourneyWaiting title={SIGN_IN_HERE_COPY.aiBrowser(name)} sub={SIGN_IN_HERE_COPY.browserSub}>
          <span>
            <Button size="sm" variant="ghost" onClick={sign.stop}>
              {SIGN_IN_HERE_COPY.stop}
            </Button>
          </span>
        </JourneyWaiting>
      );
    case 'failed':
      return (
        <div className="flex flex-col items-start gap-(--cue-space-2)">
          <p role="alert" className="m-0 text-danger">
            <UntrustedText text={here.words} />
          </p>
          <span className="flex flex-wrap gap-(--cue-space-2)">
            <Button size="sm" variant="secondary" onClick={sign.again}>
              {SIGN_IN_HERE_COPY.tryAgain}
            </Button>
            <Button size="sm" variant="ghost" onClick={sign.atTerminal}>
              {SIGN_IN_HERE_COPY.atTerminal}
            </Button>
          </span>
        </div>
      );
    case 'terminal':
      return (
        <>
          {terminal}
          <TerminalResult outcome={here.opened} />
        </>
      );
  }
}
