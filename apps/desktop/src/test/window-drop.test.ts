// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
// @ts-expect-error jsdom, this suite's own environment, ships no types, and no dependency is added here for one test.
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

/*
 * The drop that did nothing (0.37, the owner's first test round; layout design §3): the main window is built with
 * Tauri's drag-and-drop handler off (`window.rs`, whose own test checks the builder), so the page's HTML5 drops reach
 * it. That is only safe while nothing in the app listens for the drag-drop events the handler made: this checks so.
 */

const APP = fileURLToPath(new URL('../../', import.meta.url));
const SELF = join('src', 'test', 'window-drop.test.ts');

function sources(directory: string, ending: RegExp): { path: string; text: string }[] {
  return readdirSync(join(APP, directory), { recursive: true }).flatMap((entry) => {
    const relative = join(directory, String(entry));
    if (relative === SELF || !ending.test(relative) || !statSync(join(APP, relative)).isFile()) return [];
    return [{ path: relative.split(sep).join('/'), text: readFileSync(join(APP, relative), 'utf8') }];
  });
}

describe('the window leaves drag and drop to the page', () => {
  it("the main window turns Tauri's drag-drop handler off", () => {
    const window = readFileSync(join(APP, 'src-tauri', 'src', 'window.rs'), 'utf8');
    const build = window.slice(window.indexOf('pub fn build_main('), window.indexOf('builder.build()'));
    expect(build).toContain('.disable_drag_drop_handler()');
  });

  it("only the drop window listens for Tauri's drag-drop events", () => {
    const listeners = [/onDragDropEvent/, /tauri:\/\/drag/, /on_drag_drop_event/, /DragDropEvent/];
    for (const file of [...sources('src', /\.(?:ts|tsx)$/), ...sources(join('src-tauri', 'src'), /\.rs$/)])
      for (const listener of listeners)
        expect(
          listener.test(file.text) && !file.path.endsWith('window.rs') && !file.path.endsWith('profile_file.rs'),
          `${file.path}: ${listener}`,
        ).toBe(false);
  });

  /*
   * What the window does with a drop is driven in Rust, with real events (`profile_file.rs`). How it is built can't be:
   * that takes a runtime, and tauri's mock one is behind a feature nothing here turns on. So this reads the one builder
   * call and nothing around it, and a word elsewhere in the file can't answer for it.
   */
  it('the drop window is built with its own handler on, and goes nowhere', () => {
    const whole = readFileSync(join(APP, 'src-tauri', 'src', 'profile_file.rs'), 'utf8');
    const from = whole.indexOf('WebviewWindowBuilder::new(');
    const builder = whole.slice(from, whole.indexOf('.build()?', from));
    expect(from).toBeGreaterThan(-1);
    expect(builder).toContain('PROFILE_DROP');
    expect(builder).not.toContain('disable_drag_drop_handler');
    expect(builder).toContain('.on_navigation(is_app_origin)');
    expect(builder).toContain('.on_new_window(|_, _| NewWindowResponse::Deny)');
    expect(builder).toContain('.on_download(|_, _| false)');
  });

  it('the drop window’s page, as a browser reads it, can run nothing and go nowhere', () => {
    const html = readFileSync(join(APP, 'public', 'profile-drop.html'), 'utf8');
    const page = new JSDOM(html).window.document as Document;
    const all = [...page.querySelectorAll('*')];
    expect(all.length).toBeGreaterThan(3);
    expect(
      all
        .flatMap((each) => [...each.attributes].map((attribute) => attribute.name))
        .filter((name) => /^on/i.test(name)),
    ).toEqual([]);
    expect(page.querySelectorAll('script, iframe, object, embed, form, a, base, meta[http-equiv]').length).toBe(0);
    expect([...page.querySelectorAll('link')].map((link) => link.getAttribute('href'))).toEqual(['/profile-drop.css']);
    const css = readFileSync(join(APP, 'public', 'profile-drop.css'), 'utf8');
    expect(css).not.toMatch(/url\(|@import/i);
  });

  it('every capability there is leaves the drop window out, and the page without the dialog', () => {
    const folder = join(APP, 'src-tauri', 'capabilities');
    const files = readdirSync(folder);
    expect(files.length).toBeGreaterThan(0);
    for (const name of files) {
      expect(name.endsWith('.json'), `${name}: a capability this test can't read`).toBe(true);
      const capability = JSON.parse(readFileSync(join(folder, name), 'utf8')) as {
        windows?: string[];
        webviews?: string[];
        permissions: (string | { identifier: string })[];
      };
      const labels = [...(capability.windows ?? []), ...(capability.webviews ?? [])];
      expect(labels.includes('profile-drop'), `${name} names it`).toBe(false);
      expect(
        labels.filter((label) => label.includes('*')),
        `${name} takes it in`,
      ).toEqual([]);
      const granted = capability.permissions.map((each) => (typeof each === 'string' ? each : each.identifier));
      expect(granted.filter((each) => each.startsWith('dialog'))).toEqual([]);
    }
  });
});
