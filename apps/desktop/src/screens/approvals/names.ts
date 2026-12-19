/**
 * The names an approval's title says (screens rework §3 W1, board `approvals.html`): who a message goes to and which
 * conversation. A mail address stays in the title, beside the name the person gave its owner in People, where they gave
 * one; a Slack conversation is named by Slack's own name for it (`slackChannels`, read-only), asked once for each
 * account's ids, and kept inside its envelope, since an outsider can name a channel (the security review of phase 7a,
 * LOW-3). Nothing is named where it cannot be read: the address or the plain words stand.
 */
import { useEffect, useMemo, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { useAppData } from '../../data.tsx';
import { splitEnvelopes } from '../../envelope.ts';
import { supports } from '../../gates.ts';
import { useCall } from '../../hooks/use-call.ts';
import { readPeople } from '../../search.ts';

/** A Slack conversation's id, as Slack writes one. */
const SLACK_CONVERSATION = /^[CGD][A-Z0-9]{2,20}$/u;

/** The text inside an envelope, or the text as it is. */
export function bare(text: string): string {
  const parts = splitEnvelopes(text);
  return parts
    .map((part) => part.text)
    .join('')
    .trim();
}

/** A mail address in a recipient, lower case: the part in `<…>`, or the whole when it is one. */
export function addressOf(recipient: string): string | null {
  const text = bare(recipient);
  const angled = /<([^<>\s@]+@[^<>\s@]+)>/u.exec(text)?.[1];
  const address = angled ?? (/^[^\s@<>]+@[^\s@<>]+$/u.test(text) ? text : null);
  return address === null ? null : address.toLowerCase();
}

/** A Slack conversation id in a recipient, or null. */
export function conversationOf(recipient: string): string | null {
  const text = bare(recipient);
  return SLACK_CONVERSATION.test(text) ? text : null;
}

export interface ApprovalNames {
  /** The name the person gave a mail address's owner in People; null where they gave none. */
  person(recipient: string): string | null;
  /**
   * A Slack conversation's name, as Slack gives it, still inside its envelope (an outsider can name a channel), by
   * account and id; null when not read.
   */
  place(accountId: string | null, recipient: string): string | null;
}

/**
 * People by mail address, by the name the person gave them in People (`label`) and nothing else: a handle's name or a
 * person's display name is the sender's own latest word for themselves (the security review of phase 7a, LOW-3), and
 * never stands for the address.
 */
function mailNames(value: unknown): Map<string, string> {
  const names = new Map<string, string>();
  for (const person of readPeople(value) ?? []) {
    const label = person.label?.trim() ?? '';
    if (label === '') continue;
    for (const { handle } of person.handles) {
      if (!handle.startsWith('email:')) continue;
      const address = handle.slice('email:'.length).toLowerCase();
      if (!names.has(address)) names.set(address, label);
    }
  }
  return names;
}

/** Slack's answer to `channels --ids`, read: names by id, each as it came (a sender's field). */
function channelNames(value: unknown): Map<string, string> {
  const names = new Map<string, string>();
  const channels =
    typeof value === 'object' && value !== null && Array.isArray((value as { channels?: unknown }).channels)
      ? ((value as { channels: unknown[] }).channels as unknown[])
      : [];
  for (const channel of channels) {
    if (typeof channel !== 'object' || channel === null) continue;
    const { id, name, isIm } = channel as { id?: unknown; name?: unknown; isIm?: unknown };
    if (typeof id !== 'string' || isIm === true || typeof name !== 'string' || bare(name) === '') continue;
    names.set(id, name);
  }
  return names;
}

/**
 * The names for `approvals`: the People list read once, and Slack asked once per account for the conversations its
 * approvals go to, where the installed CLI reads them (0.37.0).
 */
export function useApprovalNames(
  approvals: readonly {
    readonly channel: string | null;
    readonly accountId: string | null;
    readonly to: readonly string[];
  }[],
  accountName: (id: string) => string | null,
): ApprovalNames {
  const bridge = useBridge();
  const { installation } = useAppData();
  const version = installation.state === 'ready' ? installation.value.version : null;
  const present = installation.state === 'ready' ? installation.value.present : [];
  const searchOn = supports(version, 'search');
  const { result } = useCall<unknown>(searchOn ? { kind: 'searchPeople' } : null);
  const people = useMemo(() => (result.state === 'ready' ? mailNames(result.value) : new Map()), [result]);

  // The Slack conversations to name, by account name: a stable key, so a poll that changes nothing asks nothing.
  const wanted = useMemo(() => {
    const byAccount = new Map<string, Set<string>>();
    for (const approval of approvals) {
      if (approval.channel !== 'slack' || approval.accountId === null) continue;
      const name = accountName(approval.accountId);
      const id = approval.to[0] === undefined ? null : conversationOf(approval.to[0]);
      if (name === null || id === null) continue;
      const ids = byAccount.get(name) ?? new Set<string>();
      ids.add(id);
      byAccount.set(name, ids);
    }
    return JSON.stringify([...byAccount].map(([name, ids]) => [name, [...ids].sort().slice(0, 50)]).sort());
  }, [approvals, accountName]);
  const [places, setPlaces] = useState<ReadonlyMap<string, ReadonlyMap<string, string>>>(() => new Map());
  const slackOn = supports(version, 'appApprovals') && present.includes('slack');
  useEffect(() => {
    if (!slackOn) return;
    let live = true;
    const asked = JSON.parse(wanted) as [string, string[]][];
    for (const [workspace, ids] of asked) {
      if (ids.length === 0) continue;
      void bridge
        .cli({ kind: 'slackChannels', workspace, ids })
        .then((answer) => {
          if (!live || answer.status !== 'ok') return;
          const named = channelNames(answer.data);
          setPlaces((before) => new Map(before).set(workspace, named));
        })
        .catch(() => undefined);
    }
    return () => {
      live = false;
    };
  }, [bridge, wanted, slackOn]);

  return useMemo(
    () => ({
      person: (recipient) => {
        const address = addressOf(recipient);
        return address === null ? null : (people.get(address) ?? null);
      },
      place: (accountId, recipient) => {
        const id = conversationOf(recipient);
        const workspace = accountId === null ? null : accountName(accountId);
        if (id === null || workspace === null) return null;
        return places.get(workspace)?.get(id) ?? null;
      },
    }),
    [people, places, accountName],
  );
}
