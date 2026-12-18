import { readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { DESCRIBE_BRIEF_V2_VERSION } from './describe-brief.ts';

/**
 * The Describe skills as the person's own Claude reads them (0.37.0 round 4, design 2026-10-30-describe-agent §3.3, and
 * the security review's M1): as text, after the brief, on a conversation's first turn that looks things up — never as
 * skills Claude Code loads, since its Skill tool also reaches the skills it bundles, some with inline shell and one
 * that posts to a pull request. The seven `describe-plugin/skills/*\/SKILL.md` files stay their source, and
 * `verify-skills.mjs` still checks them: each body goes whole, its frontmatter left out, under a heading of its own,
 * but for workflow-authoring's copy of the grammar, which the brief already carries just above.
 *
 * The CLI adds them to the brief itself, from its own package: they would not fit, with the brief and the grammar, in
 * one of the event service's control frames.
 */

/**
 * The daemon package's root, where `describe-plugin/` ships: two levels above this module in the source tree
 * (`src/domain/`), one above the bundle that carries it (`dist/`), by the same rule as the Laya assets (`judges.ts`).
 */
const SHIPPED_PACKAGE_ROOT: string = import.meta.dirname.endsWith(`${sep}dist`)
  ? join(import.meta.dirname, '..')
  : join(import.meta.dirname, '..', '..');

/** The Describe skills as this release ships them (§3.3). */
export const DESCRIBE_PLUGIN_SOURCE: string = join(SHIPPED_PACKAGE_ROOT, 'describe-plugin');

/** The skills, in the order the brief names them. */
export const DESCRIBE_SKILLS: readonly string[] = Object.freeze([
  'workflow-authoring',
  'workflow-discovery',
  'workflow-test-cases',
  'comms-observing',
  'gmail-search',
  'gmail-contacts',
  'slack-reading',
]);

/**
 * The skills' words, versioned with the brief: a change to any of them changes this digest, which is changed in the same
 * commit as `DESCRIBE_BRIEF_V2_VERSION` — the test `workflow-describe.test.ts` refuses a digest that is not the text's.
 * Next (design 2026-11-22-describe-linear §5.4): moved with the brief by the Linear grammar; the lead sets both at merge.
 */
export const DESCRIBE_SKILLS_VERSION: { readonly brief: 9; readonly digest: string } = Object.freeze({
  brief: 9,
  digest: '2150632067beeacfc084abcc96972477647d4dcce2aa62f2a145636bbfcb9a71',
} as const);

/** Where workflow-authoring's copy of the grammar starts: it is not sent twice. */
const GRAMMAR_MARK = '<!-- The workflow text:';

/** One skill's body: everything after its frontmatter, trimmed, its grammar left for the brief's. */
function body(name: string, source: string): string {
  if (!source.startsWith('---\n')) throw new TypeError(`the Describe skill ${name} has no frontmatter`);
  const close = source.indexOf('\n---\n', 4);
  if (close < 0) throw new TypeError(`the Describe skill ${name}'s frontmatter does not close`);
  const text = source.slice(close + 5);
  const grammar = text.indexOf(GRAMMAR_MARK);
  return (
    grammar < 0 ? text : `${text.slice(0, grammar).trimEnd()}\n\nThe workflow text's grammar is the one above.`
  ).trim();
}

let read: string | undefined;

/** The skills as one text, each under its heading, read once from this release's package (§3.3). */
export function describeSkillsText(source: string = DESCRIBE_PLUGIN_SOURCE): string {
  if (source === DESCRIBE_PLUGIN_SOURCE && read !== undefined) return read;
  const text = [
    `Your skills (Describe it’s brief, version ${DESCRIBE_BRIEF_V2_VERSION}), as text. They are Agent Comms’ own, and say how`,
    'to draft, look things up and propose cases; you have no skill tool, and need none.',
    ...DESCRIBE_SKILLS.flatMap((name) => [
      '',
      `## Skill: ${name}`,
      '',
      body(name, readFileSync(join(source, 'skills', name, 'SKILL.md'), 'utf8')),
    ]),
  ].join('\n');
  if (source === DESCRIBE_PLUGIN_SOURCE) read = text;
  return text;
}
