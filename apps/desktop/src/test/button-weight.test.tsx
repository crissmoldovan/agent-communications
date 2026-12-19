/**
 * Which button reads first (the owner, 2026-12-04, Describe it's Start beside Start from scratch: "the order of magnitude
 * of those buttons is not correct"). The main button is accent words in a thin accent edge, no fill; every other button
 * is muted words, no edge and no fill. The app does it in `styles.css` by tokens and one class rule, so this pins
 * both halves: the rules are there, and cue-ui's buttons still carry the classes and tokens those rules reach.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Button } from '@cueplusplus/ui';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

const STYLES = readFileSync(join(process.cwd(), 'src', 'styles.css'), 'utf8');

/** The body of the first rule whose selector is exactly `selector`. */
function rule(selector: string): string {
  const at = STYLES.indexOf(`${selector} {`);
  expect(at, `no rule for ${selector}`).toBeGreaterThanOrEqual(0);
  return STYLES.slice(at, STYLES.indexOf('}', STYLES.indexOf('{', at)));
}

describe('button weight', () => {
  it('a secondary button has no ground and no edge, in every theme and mode', () => {
    const body = rule('[data-theme][data-theme][data-theme]');
    expect(body).toMatch(/--cue-style-secondary-edge:\s*transparent;/);
    expect(body).toMatch(/--cue-style-secondary-hover-edge:\s*transparent;/);
    expect(body).toMatch(/--cue-style-secondary-ground:\s*transparent;/);
    expect(body).toMatch(/--cue-style-secondary-hover-ground:\s*var\(--cue-surface-2\);/);
    expect(body).toMatch(/--cue-style-secondary-cut:\s*none;/);
    expect(body).toMatch(/--cue-accent-fill:\s*transparent;/);
  });

  it('the main button has an accent edge', () => {
    expect(rule('.cue-press.bg-accent-fill.text-accent-fill-fg')).toMatch(/border-color:[^;]*var\(--cue-accent\)/);
  });

  it("cue-ui's buttons still carry what those rules reach", () => {
    render(
      <>
        <Button variant="primary">Start</Button>
        <Button variant="secondary">Start from scratch</Button>
      </>,
    );
    const main = screen.getByRole('button', { name: 'Start' }).className.split(/\s+/);
    expect(main).toEqual(expect.arrayContaining(['cue-press', 'bg-accent-fill', 'text-accent-fill-fg', 'border']));
    const other = screen.getByRole('button', { name: 'Start from scratch' }).className;
    expect(other).toContain('var(--cue-style-secondary-ground');
    expect(other).toContain('var(--cue-style-secondary-edge');
    expect(other).toContain('var(--cue-style-secondary-hover-edge');
    expect(other).toContain('cue-cut-secondary');
    expect(other.split(/\s+/)).not.toContain('bg-accent-fill');
  });
});
