// @vitest-environment node
/**
 * A project hard rule (the owner, 2026-11-16): never a left highlight on a rounded container — no coloured stripe down a
 * card's, a panel's, a callout's or a row's left edge ("This is very AI sloppish. Make this a project hard rule."). A
 * state shows as a dot and a word, or the container's own tint. This test reads every class string in the app's source
 * and refuses: a left (or inline-start) border in a colour, anywhere; and on anything rounded, a left border thicker than
 * a hairline or an inset shadow drawn as a left stripe. A neutral hairline that guides a nested list, or a quote's neutral
 * rule on a square block, is not a highlight and passes.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('..', import.meta.url));

function sources(directory = SRC, out: [string, string][] = []): [string, string][] {
  for (const name of readdirSync(directory)) {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) {
      if (name !== 'test') sources(path, out);
    } else if (/\.(tsx?|css)$/.test(name)) {
      out.push([relative(SRC, path).replaceAll('\\', '/'), readFileSync(path, 'utf8')]);
    }
  }
  return out;
}

/** Every quoted or template string in a file: where class names live. */
function strings(text: string): string[] {
  return Array.from(text.matchAll(/(["'`])((?:\\.|(?!\1)[^\\])*)\1/gs), (match) => match[2] ?? '');
}

const COLOUR =
  '(?:accent|warn|warning|danger|error|ok|success|info|primary|focus|\\(--cue-(?:accent|warn|danger|ok|success|info|focus)[^)]*\\)|\\[(?:#|rgb|hsl|var\\(--cue-(?:accent|warn|danger|ok|success|info)))';
/** A left or inline-start border in a colour. */
const COLOURED_LEFT = new RegExp(`(?:^|\\s)(?:[a-z-]+:)*border-(?:l|s)-${COLOUR}`);
/** A left or inline-start border thicker than a hairline. */
const THICK_LEFT = /(?:^|\s)(?:[a-z-]+:)*border-(?:l|s)-(?:[2-9]|\[(?:[2-9]|\d{2,})px\])/;
/** An inset shadow drawn as a left stripe. */
const INSET_STRIPE = /shadow-\[inset_[2-9]px_0/;
const ROUNDED = /(?:^|\s)(?:[a-z-]+:)*rounded(?:-|\s|$)/;
/** CSS: a left border on a rule that also rounds its corners. */
const CSS_RULE = /\{[^}]*\}/g;

function offences(path: string, text: string): string[] {
  const found: string[] = [];
  if (path.endsWith('.css')) {
    for (const rule of text.match(CSS_RULE) ?? []) {
      if (/border-radius/.test(rule) && /border-(?:left|inline-start)\s*:\s*[2-9]/.test(rule))
        found.push(rule.slice(0, 120));
    }
    return found;
  }
  for (const value of strings(text)) {
    if (COLOURED_LEFT.test(value)) found.push(value.slice(0, 160));
    else if (ROUNDED.test(value) && (THICK_LEFT.test(value) || INSET_STRIPE.test(value)))
      found.push(value.slice(0, 160));
  }
  return found;
}

describe('no left highlight on a rounded container (project hard rule)', () => {
  it('no class string in the app draws a coloured or thick left stripe on a rounded container', () => {
    const bad = sources().flatMap(([path, text]) => offences(path, text).map((value) => `${path}: ${value}`));
    expect(bad).toEqual([]);
  });

  it('the guard catches the patterns it is for, and passes the neutral guides', () => {
    expect(offences('x.tsx', `<div className="rounded-control border-l-4 border-warn p-2">`)).toHaveLength(1);
    expect(offences('x.tsx', `<div className="border-l-2 border-l-accent">`)).toHaveLength(1);
    expect(offences('x.tsx', `<div className="rounded-lg border-s-(--cue-warn)">`)).toHaveLength(1);
    expect(offences('x.tsx', `<div className="rounded-xl shadow-[inset_3px_0_0_var(--cue-accent)]">`)).toHaveLength(1);
    expect(offences('x.css', `.card{border-radius:12px;border-left:3px solid var(--warn)}`)).toHaveLength(1);
    // A nested list's hairline guide, and a quote's neutral rule on a square block, are not highlights.
    expect(offences('x.tsx', `<div className="ml-5 border-border border-l pl-2">`)).toEqual([]);
    expect(offences('x.tsx', `<div className="border-border border-s-2 ps-3">`)).toEqual([]);
  });
});
