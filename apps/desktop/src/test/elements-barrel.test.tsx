/*
 * cue-ui's elements barrel in this app (0.37 test round 4, design 2026-10-30 §2): it statically imports
 * `ActivityGraph`'s optional peer `heat-graph`, which the app does not install, so `vite.config.ts` points that name at
 * a stand-in (`src/stubs/heat-graph.ts`). These hold the three things that makes true: the barrel loads and its pieces
 * draw (`ToolGroup` here); drawing `ActivityGraph` fails rather than drawing an empty graph; and no source of the app
 * names `ActivityGraph`, so nothing comes to draw it.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { ActivityGraph, ToolGroup } from '@cueplusplus/ui/elements';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { NOT_DRAWN } from '../stubs/heat-graph.ts';

// jsdom gives `import.meta.url` no file scheme; Vitest's own `import.meta.filename` is the file's path.
const SRC = join(dirname(import.meta.filename), '..');

/** The app's sources but this test and the stand-in, each as its path under `src/` and its text. */
function sources(): { path: string; text: string }[] {
  const skipped = new Set([join('test', 'elements-barrel.test.tsx'), join('stubs', 'heat-graph.ts')]);
  return readdirSync(SRC, { recursive: true })
    .map(String)
    .filter((path) => /\.(?:ts|tsx)$/.test(path) && !skipped.has(path) && statSync(join(SRC, path)).isFile())
    .map((path) => ({ path: path.split(sep).join('/'), text: readFileSync(join(SRC, path), 'utf8') }));
}

describe("cue-ui's elements barrel", () => {
  it('loads, and its ToolGroup draws', () => {
    render(
      <ToolGroup
        label="Looked things up in acme/slack"
        variant="inline"
        open={false}
        tools={[{ id: 't1', name: 'slack_people', target: 'Sam', state: 'done' }]}
      />,
    );
    expect(screen.getByRole('button', { name: /Looked things up in acme\/slack/ })).toBeTruthy();
  });

  it('drawing ActivityGraph fails: heat-graph is a stand-in', () => {
    // React says what threw on the console as well; the test reads the throw.
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(() =>
        render(<ActivityGraph data={[]} start="2026-10-01" end="2026-10-30" title="Runs" total="0 runs" />),
      ).toThrow(NOT_DRAWN);
    } finally {
      quiet.mockRestore();
    }
  });

  it('renders no HTML and no Markdown: nothing the barrel loads parses markup', () => {
    // The barrel's own files, as the package ships them: none sets HTML, and none imports a Markdown renderer.
    const barrel = join(
      dirname(import.meta.filename),
      '..',
      '..',
      'node_modules',
      '@cueplusplus',
      'ui',
      'dist',
      'elements',
    );
    const index = readFileSync(join(barrel, 'index.js'), 'utf8');
    const files = [...index.matchAll(/from "\.\/([^"]+\.js)"/g)].map((match) => match[1] as string);
    expect(files.length).toBeGreaterThan(50);
    expect(files).not.toContain('markdown.js');
    expect(files).not.toContain('generative.js');
    // Spelt in parts, so this file is not itself a source that names them (`repo-rules.test.ts`).
    const markup = new RegExp(
      [
        ['dangerously', 'Set', 'Inner', 'HTML'].join(''),
        `\\b${['inner', 'HTML'].join('')}\\b`,
        'react-markdown',
        'rehype',
        '\\./markdown\\.js',
        '\\./generative\\.js',
      ].join('|'),
    );
    const parsing = files.filter((file) => markup.test(readFileSync(join(barrel, file), 'utf8')));
    expect(parsing).toEqual([]);
  });

  it('no source of the app names ActivityGraph', () => {
    const naming = sources().filter(({ text }) => /\bActivityGraph\b/.test(text));
    expect(naming.map(({ path }) => path)).toEqual([]);
  });
});
