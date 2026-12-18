// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FRAME_MIN_PX, MIN_WINDOW_PX } from '../components/Workspace.tsx';

/*
 * Nothing in the frame folds by itself (the owner, 2026-11-18): the window is never narrower than the main sidebar with
 * its names, a screen's rail, a list and its detail, each at its least, with their seams. Rust sets the window's least
 * size; this holds the two to each other.
 */
describe('the window’s least width', () => {
  it('is the sidebar, a rail, a list and its detail at their least, as window.rs sets it', () => {
    const { sections, rail, list, detail, seam } = FRAME_MIN_PX;
    expect(MIN_WINDOW_PX).toBe(sections + rail + list + detail + 3 * seam);
    expect(MIN_WINDOW_PX).toBe(1016);
    const rust = readFileSync(fileURLToPath(new URL('../../src-tauri/src/window.rs', import.meta.url)), 'utf8');
    expect(rust).toContain(`.min_inner_size(${MIN_WINDOW_PX}.0, 600.0)`);
  });
});
