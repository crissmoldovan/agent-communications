// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/*
 * cue-ui 0.34.0's gliding marks and swipeable tabs (cue-ui-79, cue-ui-80), which a component draws only when asked:
 * every tab strip holds a `Tabs.Indicator`, every segmented control and the sidebar take `indicator`, and every tab
 * strip is a page's own, so each swipes. Read from the source, so a strip or a control added later is held to it too;
 * `marks.test.tsx` sees the same in the rendered app.
 */

const SRC = fileURLToPath(new URL('../', import.meta.url));

/**
 * Every `.tsx` the app is built from, by its path under `src/`, with its text. Only `src/test` is left out: a folder of
 * the app's own named `test`, as the workflow test bench's is, is source like any other.
 */
function sources(): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const tests = join(SRC, 'test');
  const walk = (directory: string) => {
    for (const name of readdirSync(directory)) {
      const path = join(directory, name);
      if (statSync(path).isDirectory()) {
        if (path !== tests) walk(path);
      } else if (name.endsWith('.tsx'))
        out.push([relative(SRC, path).replaceAll('\\', '/'), readFileSync(path, 'utf8')]);
    }
  };
  walk(SRC);
  return out;
}

/** Each opening tag of `<name` in `text`, up to the `>` that closes it outside any `{…}` expression. */
function openingTags(text: string, name: string): string[] {
  const tags: string[] = [];
  const pattern = new RegExp(`<${name.replace('.', '\\.')}(?![\\w.])`, 'g');
  for (const match of text.matchAll(pattern)) {
    let depth = 0;
    for (let i = match.index; i < text.length; i += 1) {
      const char = text[i];
      if (char === '{') depth += 1;
      else if (char === '}') depth -= 1;
      else if (char === '>' && depth === 0) {
        tags.push(text.slice(match.index, i + 1));
        break;
      }
    }
  }
  return tags;
}

/** Whether a JSX opening tag sets the boolean `prop`, bare or as `{true}`. */
const sets = (tag: string, prop: string): boolean => new RegExp(`\\s${prop}(?:=\\{true\\})?(?=[\\s/>])`).test(tag);

describe('the marks and the swipe, in the source', () => {
  const files = sources();

  it('reads the whole app, the test bench’s folder too, and none of its tests', () => {
    const paths = files.map(([path]) => path);
    expect(paths).toContain('screens/workflows/test/TestPanel.tsx');
    expect(paths.filter((path) => path.startsWith('test/'))).toEqual([]);
  });

  it('every tab strip holds a gliding indicator', () => {
    let lists = 0;
    for (const [path, text] of files) {
      for (const tag of ['Tabs.List', 'ScrollableTabsList']) {
        for (const [index, open] of [...text.matchAll(new RegExp(`<${tag.replace('.', '\\.')}\\b`, 'g'))].entries()) {
          const close = text.indexOf(`</${tag}>`, open.index);
          expect(close, `${path}: ${tag} ${index + 1} closes`).toBeGreaterThan(-1);
          expect(text.slice(open.index, close), `${path}: ${tag} ${index + 1}`).toContain('<Tabs.Indicator />');
          lists += 1;
        }
      }
    }
    // Events' went with its tabs (0.37 test round 3, spec §5.2), and Accounts' channels with its screen (N14);
    // Deliveries' two went when Who gets events moved into the workspace's settings (screens rework design §4), and the
    // Queue's when it folded into Active work; an account's page has its parts as tabs; and an item opened beside its
    // list has its parts as tabs where there is no room for them as a column, as a screen drawn as another's part does
    // (`ScreenParts`). Approvals' Waiting and Recent went for its list's Show menu (screens rework design 2026-11-16, L2).
    // An event subscriber's page has About and Secrets (board `workspace-settings.html`).
    expect(lists).toBe(3);
  });

  it('every tab strip is a page-level one, on the screens that have one, and swipes', () => {
    const roots = files.flatMap(([path, text]) => openingTags(text, 'Tabs.Root').map((tag) => [path, tag] as const));
    expect(roots.map(([path]) => path).sort()).toEqual([
      'components/ScreenParts.tsx',
      'screens/accounts/AccountPage.tsx',
      'screens/events/SubscribersTab.tsx',
    ]);
    for (const [path, tag] of roots) expect(sets(tag, 'swipe'), `${path}: ${tag}`).toBe(true);
  });

  it('every segmented control glides', () => {
    const controls = files.flatMap(([path, text]) =>
      openingTags(text, 'SegmentedControl').map((tag) => [path, tag] as const),
    );
    // 0.35.0's Tools for agents add one; 0.36.0's designer adds eight: its views, and its steps' settings (where, with,
    // mode, a route's way, a judge's unsure, a worktree's clean-up, a wait's what-for); 0.37 round 3's Describe it one,
    // who drafts it (on the start page since round 4); round 4's one, what the right side shows beside the
    // conversation, went for the toolbar's buttons, which choose it (2026-11-13, said once); 2026-11-04's one, which way every workflow graph reads; the workspaces design's two, which workspace an account
    // goes in and what it is; and its screens' two: a Linear connection's workspace, and which workspace a new workflow
    // goes in (a job's choice is a select since N14, listing everything on this Mac that can do it). Where adoption's Linear goes was a fourth until the 2026-11-08 board drew it as
    // pills, with Decide later among them. The sub-navigation design adds six: Settings → Appearance's light or dark,
    // typeface and density; People's Show, All or From outside; a workflow page's Show on its Runs, and which version its
    // Technical details are of. An account page's About / Agents here switch went, for the rail of its parts. Messages'
    // Show and Deliveries' Show each went for a compact select, their counts in its options, as their segments did not
    // fit the list's column (the owner, 2026-11-14). Add a project's Does it have its own folder? added one (WS38's
    // addendum, 2026-11-14), and went for the journey's two answers (board `projects.html`, J1). People's Show went for a compact select too, its sort behind an icon, all on one row with
    // its find (the owner, 2026-11-16: the top took "a very large amount of the space"). Workflows' Show went for the
    // one menu on its list's title row (screens rework design 2026-11-16, L2). Your agents adds one: its two parts, How
    // agents sign and Sessions (board `agents.html`). Two went for journeys (screens rework design 2026-11-16, J1): a
    // Linear connection's workspace, which its connect journey never asks in a workspace, and Judges' local model, whose
    // set-up is the AI part's Judging journey. Add a project's own one went too: its journey asks with two answers. A
    // workflow page's Show on its Runs went for a menu button, as the board draws it (`workflows.html`, "Show: All").
    // Suggestions' Run on came with it from Analyse's How it was made, which the rule editor keeps (board
    // `workflow-tools.html`). How agents sign adds one: a Slack workspace's Posts, as the app or as you (board
    // `settings.html#sign-slack`). A session step's With went for a select, Claude Code its one choice (native sessions
    // design 2026-11-21 §9.1, board `native-sessions.html`).
    expect(controls).toHaveLength(35);
    for (const [path, tag] of controls) expect(sets(tag, 'indicator'), `${path}: ${tag}`).toBe(true);
  });

  it("the sidebar's ground glides", () => {
    const sidebars = files.flatMap(([, text]) => openingTags(text, 'AppShell.Sidebar'));
    expect(sidebars).toHaveLength(1);
    expect(sets(sidebars[0] ?? '', 'indicator')).toBe(true);
  });
});
