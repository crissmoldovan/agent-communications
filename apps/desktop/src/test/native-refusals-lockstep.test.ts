// @vitest-environment node
/**
 * The app knows a native session's refusal at approval (design 2026-11-21 §7.10) only by its message, `<step>: <words>`,
 * since the events CLI prints no reason (`workflows/native-refusals.ts`). This holds the event service's table of words
 * (`runtime/workflow/native-session-approval.ts`, `WORDS`) to the app's: a reworded or added reason fails here, rather
 * than reaching the review as the event service wrote it, without its fix.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  NATIVE_REFUSAL_COPY,
  NATIVE_REFUSAL_FIXES,
  NATIVE_REFUSAL_SERVICE_PATTERNS,
  NATIVE_REFUSAL_SERVICE_WORDS,
  nativeRefusalOf,
} from '../workflows/native-refusals.ts';

const read = (path: string) =>
  readFileSync(fileURLToPath(new URL(`../../../../packages/events-daemon/src/${path}`, import.meta.url)), 'utf8');
const source = read('runtime/workflow/native-session-approval.ts');
const activation = read('runtime/agent-sessions.ts');

/** The event service's `WORDS` table, by reason, and its words for Claude Code on this Mac but not trusted. */
function serviceWords(): Record<string, string> {
  const table = /const WORDS[^=]*=\s*Object\.freeze\(\{([\s\S]*?)\}\);/u.exec(source)?.[1] ?? '';
  const untrusted = /const UNTRUSTED_WORDS = '([^']*)';/u.exec(source)?.[1];
  return {
    ...Object.fromEntries(
      [...table.matchAll(/^\s*([A-Z_]+):\s*'([^']*)',?$/gmu)].map(([, reason, words]) => [reason, words]),
    ),
    ...(untrusted === undefined ? {} : { PROGRAM_UNTRUSTED: untrusted }),
  };
}

/**
 * The event service's own sentences for the folder and instruction-file refusals, with a made-up folder or project
 * where its template names one: each as its source writes it, so a reworded one fails here.
 */
function serviceSentences(): Record<string, string> {
  const template = (text: string, pattern: RegExp): string => {
    const found = pattern.exec(text)?.[1];
    if (found === undefined) throw new Error(`the event service no longer says ${pattern}`);
    // The source's own placeholders, `${folder}` and `${candidate.projectId}`, filled with made-up ones.
    return found.replace(/\$\{folder\}/gu, '/example/home/acme').replace(/\$\{candidate\.projectId\}/gu, 'acme-site');
  };
  return {
    SESSION_FOLDER_HOME: template(activation, /`(the session folder \$\{folder\} is your home folder itself[^`]*)`/u),
    AGENT_COMMS_FOLDER: template(
      activation,
      /`(the session folder \$\{folder\} is, or holds, a folder no session[^`]*)`/u,
    ),
    OUTSIDE_ALLOWED_ROOTS: template(
      activation,
      /`(the session folder \$\{folder\} is not inside the relay's allowed roots)`/u,
    ),
    INSTRUCTIONS_LINK: `start: ${template(source, /`\$\{stepId\}: (an instruction file in \$\{candidate\.projectId\} is a link[^`]*)`/u)}`,
  };
}

describe('a native session’s refusal at approval, in the app’s words', () => {
  it('knows every reason the event service refuses with, by the same words', () => {
    const words = serviceWords();
    expect(Object.keys(words).length).toBeGreaterThan(0);
    expect(words).toEqual(NATIVE_REFUSAL_SERVICE_WORDS);
  });

  it('reads each message back to its reason and what it names, with its words and its fix', () => {
    for (const [reason, words] of Object.entries(serviceWords())) {
      expect(nativeRefusalOf(`start: ${words}`)).toEqual({ reason, at: 'start' });
      expect(nativeRefusalOf(`client-asks: ${words}\n`)).toEqual({ reason, at: 'client-asks' });
      const known = reason as keyof typeof NATIVE_REFUSAL_FIXES;
      expect(NATIVE_REFUSAL_COPY.titles[known]).toBeTruthy();
      expect(NATIVE_REFUSAL_COPY.fixes[NATIVE_REFUSAL_FIXES[known]]).toBeTruthy();
    }
    // Any other refusal is not one of these.
    expect(nativeRefusalOf("the step start starts a session through Claude Stream, which isn't used")).toBeNull();
    expect(nativeRefusalOf('Start sessions is off')).toBeNull();
  });

  it('Claude Code on this Mac but in a folder it won’t trust has its own words, never Not on this Mac', () => {
    expect(nativeRefusalOf(`client-asks: ${serviceWords().PROGRAM_UNTRUSTED}`)).toEqual({
      reason: 'PROGRAM_UNTRUSTED',
      at: 'client-asks',
    });
    expect(NATIVE_REFUSAL_COPY.titles.PROGRAM_UNTRUSTED).not.toContain('on this Mac');
    expect(NATIVE_REFUSAL_COPY.details.PROGRAM_UNTRUSTED).toBeTruthy();
    expect(NATIVE_REFUSAL_FIXES.PROGRAM_UNTRUSTED).toBe('agent-sessions');
  });

  it('the folder and instruction-file refusals the approval shows are known by the service’s sentences, each with a fix', () => {
    const sentences = serviceSentences();
    expect(Object.keys(sentences).sort()).toEqual(Object.keys(NATIVE_REFUSAL_SERVICE_PATTERNS).sort());
    for (const [reason, sentence] of Object.entries(sentences)) {
      const refusal = nativeRefusalOf(sentence);
      expect(refusal?.reason, sentence).toBe(reason);
      const known = reason as keyof typeof NATIVE_REFUSAL_FIXES;
      expect(NATIVE_REFUSAL_COPY.titles[known]).toBeTruthy();
      expect(NATIVE_REFUSAL_COPY.fixes[NATIVE_REFUSAL_FIXES[known]]).toBeTruthy();
    }
    // A folder outside the folders a session may work in is fixed by allowing one, in Agent sessions.
    expect(NATIVE_REFUSAL_FIXES.OUTSIDE_ALLOWED_ROOTS).toBe('agent-sessions');
    expect(nativeRefusalOf(sentences.INSTRUCTIONS_LINK ?? '')?.at).toBe('start');
  });
});
