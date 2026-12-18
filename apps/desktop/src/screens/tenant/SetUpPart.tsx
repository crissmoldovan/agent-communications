/**
 * The workspace's Set up (screens rework design 2026-11-16, §6; board `workspace-settings.html` Set up): a checklist in
 * the order things are needed — an account, its sign-ins, Judging, then Linear, which may be left. How many are left
 * and a bar; what is done, in one ticked line that Show opens; then each step still to do, numbered, with what does it.
 * The next step's button is the primary one. Judging's step opens its journey here; Add an account opens its own; a
 * sign-in runs from the app on a Mac, under its step (DA17), and at a terminal elsewhere; Linear opens its connect
 * journey, or Not using Linear says it is not used.
 *
 * Its count is the cog's dot's, All workspaces' and Overview's (`set-up.ts`): one rule for all of them (W4).
 */
import { Button } from '@cueplusplus/ui';
import { Check } from 'lucide-react';
import { useState } from 'react';
import { JourneyTicked } from '../../components/JourneyParts.tsx';
import { StatusMark } from '../../components/ListItems.tsx';
import { PartHeading } from '../../components/PartHeading.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import type { TenantViewV1 } from '../../tenants.ts';
import { SignInHereView, signingIn, useSignInHere } from '../accounts/sign-in-here.tsx';
import { AI_PART_COPY, type AiHere, AiJourney } from './AiPart.tsx';
import { SET_UP_COPY, type SetUpAct, type SetUpItem, setNoLinear } from './set-up.ts';
import { useTenantView } from './TenantProvider.tsx';

export const SET_UP_PART_COPY = {
  title: 'Set up',
  left: (count: number) => `${count} to set up`,
  done: (count: number, what: string) => `${count} done: ${what}`,
  show: 'Show',
  hide: 'Hide',
  steps: 'Still to do',
  doneList: 'Done',
  useLinear: 'Use Linear',
  signedIn: 'Signed in',
} as const;

/** A quiet link-like button: Show, Use Linear (board `workspace-settings.html`). */
const LINK =
  'shrink-0 cursor-pointer border-0 bg-transparent p-0 font-medium text-(length:--cue-text-ui) text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';

/** A step's place among those left: its number in a ring. */
function StepNumber({ at }: { at: number }) {
  return (
    <span
      aria-hidden="true"
      className="flex size-[1.375rem] shrink-0 items-center justify-center rounded-full border-[1.5px] border-fg-subtle text-(length:--cue-text-label) text-fg-muted tabular-nums"
    >
      {at}
    </span>
  );
}

function Tick() {
  return (
    <span
      aria-hidden="true"
      className="flex size-[1.125rem] shrink-0 items-center justify-center rounded-full bg-(--cue-ok-soft) text-ok"
    >
      <Check className="size-3" />
    </span>
  );
}

export function SetUpPart({
  tenant,
  items,
  ai,
  onAddAccount,
  onConnectLinear,
}: {
  tenant: TenantViewV1;
  items: readonly SetUpItem[];
  ai: AiHere;
  onAddAccount: () => void;
  onConnectLinear: () => void;
}) {
  const { reload: reloadTenants } = useTenantView();
  const [shown, setShown] = useState(false);
  const [judging, setJudging] = useState(false);
  const [said, say] = useState<string | null>(null);
  // One sign-in at a time, shown under its own step; its account's list is read again as the window has the focus back.
  const [signing, setSigning] = useState<{ key: string; account: string; product: 'gmail' | 'slack' } | null>(null);
  const sign = useSignInHere({ onSignedIn: () => void reloadTenants() });
  const left = items.filter((item) => !item.done);
  const done = items.filter((item) => item.done);
  const act = async (key: string, todo: SetUpAct) => {
    say(null);
    switch (todo.kind) {
      case 'addAccount':
        onAddAccount();
        return;
      case 'judging':
        setJudging(true);
        return;
      case 'linear':
        onConnectLinear();
        return;
      case 'signIn':
        setSigning({ key, account: todo.account, product: todo.product });
        await sign.start({ channel: todo.product, account: todo.account, again: todo.again });
    }
  };
  return (
    <section aria-label={SET_UP_PART_COPY.title} className="flex max-w-[48rem] flex-col gap-(--cue-space-4)">
      <PartHeading title={SET_UP_PART_COPY.title} />
      <div data-slot="set-up-meta" className="flex items-center gap-(--cue-space-3)">
        <StatusMark tone={left.length === 0 ? 'ok' : 'warn'}>{SET_UP_PART_COPY.left(left.length)}</StatusMark>
        <span aria-hidden="true" className="h-1.5 w-36 overflow-hidden rounded-full bg-surface-3">
          <span
            data-slot="set-up-bar"
            className="block h-full bg-accent"
            style={{ width: `${items.length === 0 ? 0 : Math.round((done.length / items.length) * 100)}%` }}
          />
        </span>
      </div>
      {said === null ? null : (
        <p role="status" className="m-0 text-fg-muted">
          <UntrustedText text={said} />
        </p>
      )}
      {done.length === 0 ? null : (
        <div data-slot="set-up-done" className="flex flex-col gap-(--cue-space-2)">
          <div className="flex min-w-0 items-center gap-(--cue-space-2) text-fg-muted">
            <Tick />
            <span className="min-w-0 truncate">
              <UntrustedText
                text={SET_UP_PART_COPY.done(done.length, done.map((item) => item.doneSay ?? item.name).join(' · '))}
              />
            </span>
            <button type="button" aria-expanded={shown} onClick={() => setShown((was) => !was)} className={LINK}>
              {shown ? SET_UP_PART_COPY.hide : SET_UP_PART_COPY.show}
            </button>
          </div>
          {shown ? (
            <ul aria-label={SET_UP_PART_COPY.doneList} className="m-0 flex list-none flex-col p-0">
              {done.map((item) => (
                <li
                  key={item.key}
                  data-connect={item.key}
                  className="flex min-w-0 items-center gap-(--cue-space-3) border-border border-t py-(--cue-space-2) first:border-t-0"
                >
                  <Tick />
                  <span className="min-w-0 flex-1 truncate text-fg">
                    <UntrustedText text={item.doneSay ?? item.name} />
                  </span>
                  {item.key === 'linear' && item.doneSay === SET_UP_COPY.noLinear ? (
                    <button type="button" onClick={() => setNoLinear(tenant.word, false)} className={LINK}>
                      {SET_UP_PART_COPY.useLinear}
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      )}
      {left.length === 0 ? null : (
        <ol aria-label={SET_UP_PART_COPY.steps} className="m-0 flex list-none flex-col p-0">
          {left.map((item, index) => (
            <li
              key={item.key}
              data-connect={item.key}
              className="flex min-w-0 flex-wrap items-center gap-(--cue-space-3) border-border border-t py-(--cue-space-3) first:border-t-0"
            >
              <StepNumber at={index + 1} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="min-w-0 truncate font-medium text-fg">{item.name}</span>
                {item.sub === undefined ? null : (
                  <span className="min-w-0 truncate text-(length:--cue-text-ui) text-fg-muted">
                    <UntrustedText text={item.sub} />
                  </span>
                )}
              </span>
              {item.act === undefined ? null : (
                <span className="flex shrink-0 items-center gap-(--cue-space-2)">
                  <Button
                    size="sm"
                    variant={index === 0 ? 'primary' : 'secondary'}
                    disabled={item.act.kind === 'signIn' && signingIn(sign.here)}
                    onClick={() => {
                      if (item.act !== undefined) void act(item.key, item.act);
                    }}
                  >
                    {item.act.word}
                  </Button>
                  {item.act.kind === 'linear' ? (
                    <Button size="sm" variant="ghost" onClick={() => setNoLinear(tenant.word, true)}>
                      {SET_UP_COPY.noLinear}
                    </Button>
                  ) : null}
                </span>
              )}
              {signing?.key === item.key && sign.here.at !== 'idle' ? (
                <div data-slot="set-up-sign-in" className="w-full pl-(--cue-space-7)">
                  {sign.here.at === 'signed-in' ? (
                    <JourneyTicked>{SET_UP_PART_COPY.signedIn}</JourneyTicked>
                  ) : (
                    <SignInHereView sign={sign} account={signing.account} channel={signing.product} />
                  )}
                </div>
              ) : null}
            </li>
          ))}
        </ol>
      )}
      {judging ? (
        <AiJourney
          job="judging"
          tenant={tenant}
          ai={ai}
          onClose={() => setJudging(false)}
          onDone={() => {
            setJudging(false);
            say(AI_PART_COPY.setUpDone(AI_PART_COPY.jobs.judging, tenant.label));
          }}
        />
      ) : null}
    </section>
  );
}
