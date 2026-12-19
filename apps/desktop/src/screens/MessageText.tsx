import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useBridge } from '../bridge-context.tsx';
import { LoadingLine } from '../components/Loading.tsx';
import { SenderWords } from '../components/OutsideText.tsx';
import { useAppData } from '../data.tsx';
import { supports } from '../gates.ts';
import type { AccountsInfo } from '../messages/accounts.ts';
import type { JoinedMessage } from '../messages/join.ts';
import { TEXT_COPY, unknownSender } from '../messages/story.ts';
import { type MessageText, type TextRead, textBookOf, textTarget } from '../messages/text.ts';

/*
 * A message's text on Messages (owner feedback 2026-11-11, `messages/text.ts`): read from its channel while its card is
 * on screen — or its story is open — when nothing kept who it is from, and kept nowhere. Every word of it is the
 * sender's, shown as `SenderWords`: plain text standing on its own, marked From outside once, never boxed line by line
 * (the owner, 2026-11-13).
 */

const OFF: TextRead = { state: 'off' };
const WAITING: TextRead = { state: 'waiting' };
const UNREADABLE: TextRead = { state: 'unreadable' };

/** Whether this core lets the app read a message's text: one whose `activity items` names each command's ancestors. */
function useTextOn(): boolean {
  const { installation } = useAppData();
  return supports(installation.state === 'ready' ? installation.value.version : null, 'messageText');
}

/**
 * Whether the element given to the returned ref has come on screen, once `watching`: true from the first time it does.
 * Null where the app cannot tell, with no `IntersectionObserver`: what only being on screen asks for is then not asked.
 */
export function useOnScreen<T extends Element>(watching: boolean): [(element: T | null) => void, boolean | null] {
  const [element, setElement] = useState<T | null>(null);
  const [seen, setSeen] = useState(false);
  const canTell = typeof IntersectionObserver !== 'undefined';
  useEffect(() => {
    if (!watching || seen || element === null || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      setSeen(true);
      observer.disconnect();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [watching, seen, element]);
  return [setElement, canTell ? seen : null];
}

/** Whether `message` needs its text read at all: no sender was kept, and this core lets the app read it. */
export function useWantsText(message: JoinedMessage): boolean {
  return useTextOn() && message.sender === null;
}

/**
 * Where `message`'s text stands, asking for it once `onScreen` is true: off when a sender was kept, its channel reads
 * none, this core is older, or `onScreen` is null (nothing can tell); waiting while the accounts are read or until it
 * is on screen; then reading, read, or why not.
 */
export function useMessageText(
  message: JoinedMessage,
  accounts: AccountsInfo,
  accountsLoading: boolean,
  onScreen: boolean | null,
): TextRead {
  const bridge = useBridge();
  const on = useTextOn();
  const book = textBookOf(bridge);
  const target = useMemo(() => textTarget(message, accounts), [message, accounts]);
  const key = target.kind === 'read' ? target.key : null;
  const read = useSyncExternalStore(book.subscribe, () => (key === null ? undefined : book.read(key)));
  useEffect(() => {
    if (on && onScreen === true && !accountsLoading && target.kind === 'read') book.want(target);
  }, [on, onScreen, accountsLoading, target, book]);
  if (!on || target.kind === 'off' || onScreen === null) return OFF;
  if (accountsLoading) return read ?? WAITING;
  if (target.kind === 'unreadable') return UNREADABLE;
  return read ?? WAITING;
}

/** Why a read gave no text, in plain words; null when there is nothing to say. */
function reasonOf(read: TextRead, channel: string): string | null {
  if (read.state === 'unreadable') return TEXT_COPY.unreadable;
  if (read.state === 'failed') return TEXT_COPY.why[read.why](channel);
  return null;
}

/** Who sent it and what about, the sender's words standing on their own. */
function From({ text }: { text: MessageText }) {
  if (text.address === null && text.subject === null) return null;
  return (
    <span className="flex min-w-0 flex-col gap-(--cue-space-1)">
      {text.address === null ? null : (
        <span className="text-(length:--cue-text-label) text-fg-muted">
          <SenderWords text={text.address} />
        </span>
      )}
      {text.subject === null ? null : (
        <span className="font-medium text-fg" data-slot="message-subject">
          <SenderWords text={text.subject} />
        </span>
      )}
    </span>
  );
}

/**
 * What a card says in its sender's place while nothing names one: a short placeholder while its text is read; else
 * what it is, and why it could not be read when there is a reason.
 */
export function CardPending({ message, read }: { message: JoinedMessage; read: TextRead }) {
  const { channel } = message;
  if (read.state === 'waiting' || read.state === 'reading') {
    return (
      <span data-slot="message-text-loading">
        <LoadingLine label={TEXT_COPY.reading(channel)} />
      </span>
    );
  }
  const reason = reasonOf(read, channel);
  return (
    <span className="flex min-w-0 flex-col gap-(--cue-space-1)">
      <span className="font-normal text-fg-muted">{unknownSender(channel)}</span>
      {reason === null ? null : (
        <span data-slot="message-text-problem" className="font-normal text-(length:--cue-text-label) text-fg-subtle">
          {reason}
        </span>
      )}
    </span>
  );
}

/** Why a message's text could not be read, in plain words, as a quiet line; nothing while there is nothing to say. */
export function TextProblem({ message, read }: { message: JoinedMessage; read: TextRead }) {
  const reason = reasonOf(read, message.channel);
  if (reason === null) return null;
  return (
    <span data-slot="message-text-problem" className="text-(length:--cue-text-label) text-fg-subtle">
      {reason}
    </span>
  );
}

/**
 * A story's sender and text, when nothing kept who it is from: its address and subject — the story's title names who
 * sent it — then all it says, the sender's words standing on their own; or what a card says, with why.
 */
export function StoryText({ message, read }: { message: JoinedMessage; read: TextRead }) {
  if (read.state !== 'read') return <CardPending message={message} read={read} />;
  return (
    <div className="flex min-w-0 flex-col gap-(--cue-space-2)">
      <From text={read.text} />
      <div data-slot="message-text-full" className="text-fg leading-normal">
        <SenderWords text={read.text.text} />
      </div>
      {read.text.cut ? (
        <span className="text-(length:--cue-text-label) text-fg-subtle">{TEXT_COPY.cut(message.channel)}</span>
      ) : null}
    </div>
  );
}
