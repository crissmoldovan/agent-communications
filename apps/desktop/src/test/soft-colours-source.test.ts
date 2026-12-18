// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/*
 * The soft grounds of ok, warn and danger. cue-ui's Tailwind theme (`@cueplusplus/tokens/tailwind.css`) names a colour
 * utility for `accent-soft` only: `bg-ok-soft`, `bg-warn-soft` and `bg-danger-soft` match no colour, so Tailwind writes
 * no rule for them and the ground they meant is never drawn. The variable form, `bg-(--cue-ok-soft)` (or
 * `bg-(color:--cue-ok-soft)`), reads the theme's own variable and is drawn in every theme. Read from the source, so a
 * class added later is held to it too.
 */

const SRC = fileURLToPath(new URL('../', import.meta.url));

/**
 * Every `.ts` and `.tsx` the app is built from, by its path under `src/`, with its text. The tests in `src/test` are not;
 * a screen's own folder called `test` (a workflow's Test panel) is.
 */
function sources(): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const tests = join(SRC, 'test');
  const walk = (directory: string) => {
    for (const name of readdirSync(directory)) {
      const path = join(directory, name);
      if (statSync(path).isDirectory()) {
        if (path !== tests) walk(path);
      } else if (/\.tsx?$/u.test(name))
        out.push([relative(SRC, path).replaceAll('\\', '/'), readFileSync(path, 'utf8')]);
    }
  };
  walk(SRC);
  return out;
}

/**
 * Each utility in `text` naming a soft ground of ok, warn or danger by its colour's name — `bg-ok-soft`,
 * `hover:text-warn-soft`, `border-danger-soft` — with any variants before it. The variable forms are not: their
 * `--cue-ok-soft` starts after `--`, which no utility does.
 */
function namedSoftUtilities(text: string): string[] {
  return [...text.matchAll(/(?<![\w(:-])((?:[\w[\]&=-]+:)*[a-z]+-(?:ok|warn|danger)-soft)(?![\w-])/gu)].map(
    (match) => match[1] as string,
  );
}

describe('the soft grounds of ok, warn and danger, in the source', () => {
  const files = sources();

  it('the matcher finds the named form, in any utility and behind any variant, and passes the variable form', () => {
    expect(
      namedSoftUtilities(
        "a 'bg-ok-soft text-fg' b {x ? 'bg-warn-soft' : 'hover:border-danger-soft'} c dark:text-ok-soft",
      ),
    ).toEqual(['bg-ok-soft', 'bg-warn-soft', 'hover:border-danger-soft', 'dark:text-ok-soft']);
    expect(
      namedSoftUtilities('bg-(--cue-ok-soft) bg-(color:--cue-warn-soft) var(--cue-danger-soft) bg-accent-soft'),
    ).toEqual([]);
  });

  it('every one is the variable form, which the theme draws', () => {
    const named = files.flatMap(([path, text]) =>
      text.split('\n').flatMap((line, index) => namedSoftUtilities(line).map((each) => `${path}:${index + 1} ${each}`)),
    );
    expect(named).toEqual([]);
    // The scan reads the app, the Test panel's folder too: the variable form is used, and found.
    const variable = files.filter(([, text]) => /bg-\((?:color:)?--cue-(?:ok|warn|danger)-soft\)/u.test(text));
    expect(variable.length).toBeGreaterThan(0);
    expect(files.some(([path]) => path === 'screens/workflows/test/TestPanel.tsx')).toBe(true);
  });
});
