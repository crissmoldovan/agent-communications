/**
 * What Activity reads to name what its lines hold only by id (owner, 2026-11-17: "Read the thread 1 message from
 * [mira] in [D0EXAMPLE1]"). Each Slack conversation is named by Slack's own read of it (`channels --ids`, as
 * Approvals and Projects name one: read-only, kept nowhere), asked once per account and id, at most 50 ids a call. The
 * person a direct message is with, and a sender a line names only by id, are named as the People list names them, else
 * as Slack does (`PeopleNamesProvider`, which the screen puts around a session's page). Nothing is named where nothing
 * could be read: the line then says what the id is, and never shows it.
 *
 * A name Slack gives is the workspace's text, anyone's to set: it stays inside its envelope, a sender's part of the line.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { type LineNames, type LineView, type SlackPlace, slackPersonIds, slackPlaceIds } from '../activity.ts';
import { useBridge } from '../bridge-context.tsx';
import { useAppData } from '../data.tsx';
import { supports } from '../gates.ts';
import { isAccountName } from '../grammar.ts';
import { usePeopleNames, useWantNames } from '../people-names.tsx';
import { readSlackConversations } from './projects/Routing.tsx';

/** The most ids one `channels --ids` takes (`allowlist.rs`, `SLACK_CHANNEL_IDS_MAX`). */
const MOST = 50;

/** Conversations named so far, by account, then id. */
type Places = ReadonlyMap<string, ReadonlyMap<string, SlackPlace>>;

/**
 * The names for `lines`: Slack's for the conversations they name by id, asked where Slack is here and its CLI reads them
 * (0.37.0, as Approvals asks); the People list's and Slack's for the people.
 */
export function useLineNames(lines: readonly LineView[]): LineNames {
  const { installation } = useAppData();
  const ready = installation.state === 'ready' ? installation.value : null;
  const slackOn = ready?.present.includes('slack') === true && supports(ready.version, 'appApprovals');

  // The ids to name, by the account that read them: a stable key, so a timeline read again asks nothing new.
  const wanted = useMemo(() => {
    const byAccount = new Map<string, Set<string>>();
    for (const line of lines) {
      if (!isAccountName(line.account.alias)) continue;
      for (const id of slackPlaceIds(line)) {
        const ids = byAccount.get(line.account.alias) ?? new Set<string>();
        ids.add(id);
        byAccount.set(line.account.alias, ids);
      }
    }
    return JSON.stringify([...byAccount].map(([account, ids]) => [account, [...ids].sort()]).sort());
  }, [lines]);

  const slackPlace = useSlackPlaces(wanted, slackOn);
  const people = usePeopleNames();
  const personIds = useMemo(
    () => lines.flatMap((line) => slackPersonIds(line, { slackPlace, slackPerson: () => null })),
    [lines, slackPlace],
  );
  useWantNames(personIds);
  return useMemo(() => ({ slackPlace, slackPerson: (id: string) => people.get(id) ?? null }), [slackPlace, people]);
}

/**
 * The Slack conversations `wanted` names — `[[account, [id, …]], …]` as JSON, a stable key — each asked of Slack once per
 * account and id (`channels --ids`, at most 50 ids a call), where `slackOn`: what each is, once read, else null.
 */
export function useSlackPlaces(wanted: string, slackOn: boolean): (account: string, id: string) => SlackPlace | null {
  const bridge = useBridge();
  const [places, setPlaces] = useState<Places>(() => new Map());
  // Each account's id is asked once for the page's life, answered or not.
  const asked = useRef(new Set<string>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!slackOn) return;
    for (const [workspace, ids] of JSON.parse(wanted) as [string, string[]][]) {
      const fresh = ids.filter((id) => !asked.current.has(`${workspace}\u0000${id}`));
      for (const id of fresh) asked.current.add(`${workspace}\u0000${id}`);
      for (let start = 0; start < fresh.length; start += MOST) {
        const chunk = fresh.slice(start, start + MOST);
        void bridge
          .cli({ kind: 'slackChannels', workspace, ids: chunk })
          .then((answer) => {
            if (!mounted.current || answer.status !== 'ok') return;
            const found = readSlackConversations(answer.data, workspace).filter((each) => chunk.includes(each.id));
            if (found.length === 0) return;
            setPlaces((before) => {
              const mine = new Map(before.get(workspace) ?? []);
              for (const each of found) mine.set(each.id, each);
              return new Map(before).set(workspace, mine);
            });
          })
          .catch(() => undefined);
      }
    }
  }, [bridge, wanted, slackOn]);
  return useMemo(
    () =>
      (account: string, id: string): SlackPlace | null =>
        places.get(account)?.get(id) ?? null,
    [places],
  );
}
