/**
 * The event service's refusals of a target or a subscriber that has no workspace yet (design 2026-11-06-workspaces §10,
 * "Nothing gets ahead of it"), in plain words. The events CLI prints only its message, so its reason — `ITEM_NOT_PLACED`,
 * `ITEM_NOT_FOUND` — is known here by the message `store/tenant-items.ts` writes for it, and any other message is shown as
 * the event service wrote it.
 *
 * - `ITEM_NOT_PLACED` at add: one from before workspaces, which only moving this Mac over places.
 * - `ITEM_NOT_FOUND` at update: one with no version left, which is made again in its workspace.
 * - `ITEM_NOT_PLACED` at update: one that only ever wrote to the dry-run log, and would now reach somewhere: made again too.
 */

export const ITEM_REFUSAL_COPY = {
  kinds: { target: 'Its delivery target', subscriber: 'The subscriber' } as Readonly<Record<string, string>>,
  fromBefore: (what: string, id: string) =>
    `${what} ${id} is from before workspaces, so nothing says which workspace it belongs to yet. Move this Mac over to workspaces, then try again.`,
  gone: (what: string, id: string) =>
    `${what} ${id} isn’t there any more, so it can’t be changed. Make it again, under a new name, in this workspace.`,
  dryRunOnly: (what: string, id: string) =>
    `${what} ${id} has only ever written to the dry-run log, so it belongs to no workspace. Make it again, under a new name, in this workspace.`,
} as const;

const PATTERNS: readonly (readonly [RegExp, (what: string, id: string) => string])[] = [
  [
    /^the (target|subscriber) (\S+) is from before workspaces: workspace adopt places it\.?$/u,
    ITEM_REFUSAL_COPY.fromBefore,
  ],
  [
    /^there is no (target|subscriber) (\S+) to update: (?:target|subscriber) add makes one, in its workspace\.?$/u,
    ITEM_REFUSAL_COPY.gone,
  ],
  [
    /^the (target|subscriber) (\S+) would now reach somewhere: (?:target|subscriber) add says in which workspace\.?$/u,
    ITEM_REFUSAL_COPY.dryRunOnly,
  ],
];

/** A refusal's message in plain words: one of the three above, else as the event service wrote it. */
export function plainItemRefusal(message: string): string {
  const text = message.trim();
  for (const [pattern, words] of PATTERNS) {
    const found = pattern.exec(text);
    if (found !== null) return words(ITEM_REFUSAL_COPY.kinds[found[1] as string] ?? '', found[2] as string);
  }
  return message;
}
