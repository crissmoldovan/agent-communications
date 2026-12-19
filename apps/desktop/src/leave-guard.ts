import { useEffect, useRef } from 'react';

/**
 * Leaving a part that holds changes not applied yet (How agents sign's draft, the owner's words of 2026-11-18: "it
 * prevents me from navigating away so I don't lose my changes"). A part with a draft holds the way out while the draft
 * differs from what is saved (`useLeaveGuard`); every way out — the main sidebar and any screen's link (the shell's
 * `onScreen`, `NavigationProvider`), a screen's parts (`useScreenPart`: Settings' rail, Your agents' switch, an account
 * page's tabs), the workspace switcher — goes through `guardLeave`, which asks the holder first. The holder answers by
 * staying, or by discarding its draft and going on.
 *
 * Closing the main window only hides it to the tray (`window.rs`), so the draft is kept and nothing asks.
 */

interface Holder {
  /** Asks the person; `go` goes on, once the draft is discarded. */
  readonly ask: (go: () => void) => void;
}

/** The holders now, the last one asking: one part holds a draft at a time on any screen. */
const holders: Holder[] = [];

/** True while a way out the person chose goes on: a step inside it that leaves too asks nothing again. */
let passing = false;

/** Goes, unless a part holds changes not applied: then that part asks first, and `go` runs only if they leave. */
export function guardLeave(go: () => void): void {
  const holder = holders.at(-1);
  if (passing || holder === undefined) {
    go();
    return;
  }
  holder.ask(() => {
    passing = true;
    try {
      go();
    } finally {
      passing = false;
    }
  });
}

/** Whether some part holds changes not applied: what a test, or a way out that cannot wait, reads. */
export function leavingHeld(): boolean {
  return holders.length > 0;
}

/** Holds every way out while `held`; `ask` is the part's own question, which ends by calling `go` or not at all. */
export function useLeaveGuard(held: boolean, ask: (go: () => void) => void): void {
  const latest = useRef(ask);
  latest.current = ask;
  useEffect(() => {
    if (!held) return undefined;
    const holder: Holder = { ask: (go) => latest.current(go) };
    holders.push(holder);
    return () => {
      const at = holders.indexOf(holder);
      if (at >= 0) holders.splice(at, 1);
    };
  }, [held]);
}
