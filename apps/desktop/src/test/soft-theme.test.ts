// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateManifest } from '@cueplusplus/theme-base';
import { contrastRatio } from '@cueplusplus/theme-base/contrast';
import soft from '@cueplusplus/theme-soft';
import { FONT_PAIRINGS } from '@cueplusplus/tokens';
import { DEFAULT_PAINT, DEFAULT_STYLE_SET } from '@cueplusplus/ui/system';
import { describe, expect, it } from 'vitest';
import { RAIL_WIDTH } from '../Shell.tsx';
import { LOOKS, prepaintSource, STORAGE_KEY, THEME_DEFAULTS, THEME_NAMES, THEMES } from '../theme.ts';

/*
 * The soft look (the desktop design, 2026-10-24, §9), from cue-ui since 0.34.0 (CUE-571): the theme is
 * `@cueplusplus/theme-soft`, worn with cue-ui's `soft` style set, the `inter` pairing and the `glaze` pack. The app's
 * own copy of it, built with `cue-theme` since 0.28.0, is gone. These hold that the app registers cue-ui's, opens on it,
 * paints it from the package's stylesheet, keeps only what cue-ui does not ship yet, and bundles the pairing's faces.
 */

const SRC = fileURLToPath(new URL('../', import.meta.url));
const APP = fileURLToPath(new URL('../../', import.meta.url));
const read = (path: string): string => readFileSync(join(SRC, path), 'utf8');
/** A file inside one of the app's own dependencies, as installed beside it. */
const packageFile = (name: string, path: string): string => readFileSync(join(APP, 'node_modules', name, path), 'utf8');

type Mode = 'dark' | 'light';
const MODES: readonly Mode[] = ['dark', 'light'];

/** `ink` laid over `ground` at `share`, as a browser paints a translucent colour: the ground under `accent-soft`. */
function over(ink: string, ground: string, share: number): string {
  const rgb = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  const [a, b] = [rgb(ink), rgb(ground)];
  const mixed = a.map((value, i) => Math.round(value * share + (b[i] ?? 0) * (1 - share)));
  return `#${mixed.map((value) => value.toString(16).padStart(2, '0')).join('')}`;
}

/** The custom properties declared by the first rule in `css` whose selector is exactly `selector`. */
function declared(css: string, selector: string): string[] {
  const at = css.indexOf(`\n${selector} {`);
  expect(at, `a rule for ${selector}`).toBeGreaterThan(-1);
  const body = css.slice(at, css.indexOf('\n}', at));
  return [...body.matchAll(/(--cue-[\w-]+):/g)].map((match) => match[1] ?? '');
}

describe('the soft theme', () => {
  it("registers cue-ui's soft preset as soft, first, beside cue and terminal, and opens on it", () => {
    expect(THEMES[0]).toBe(soft);
    expect(soft.name).toBe('soft');
    expect(soft.package).toBe('@cueplusplus/theme-soft');
    expect(THEME_NAMES).toEqual(['soft', 'cue', 'terminal']);
    expect(THEMES.map((theme) => theme.name)).toEqual(['soft', 'cue', 'terminal']);
    expect(THEME_DEFAULTS).toMatchObject({ theme: 'soft', density: 'normal', mode: 'system' });
  });

  it("is a manifest the provider accepts, built through cue-ui's contrast gate with nothing waived", () => {
    expect(validateManifest(soft)).toEqual([]);
    expect(soft.mode).toBe('complete');
    expect(soft.supportsLight).toBe(true);
    expect(soft.contrast).toMatchObject({ passes: true, advisories: 0, waived: 0 });
  });

  it("has the mockup's corners, 8px controls and 14px surfaces, at the rung the app opens on", () => {
    expect(THEME_DEFAULTS.density).toBe('normal');
    expect(soft.densities.overrides.normal).toEqual({ 'radius-control': '8px', 'radius-surface': '14px' });
  });

  it('clears 4.5:1 on the three text pairs cue-ui-82 found short, with its smallest fixes', () => {
    for (const mode of MODES) {
      const c = soft.colors[mode];
      if (c === undefined) throw new Error(`no ${mode} palette`);
      expect(contrastRatio(c['fg-subtle'], c['surface-3']), `${mode} fg-subtle on surface-3`).toBeGreaterThanOrEqual(
        4.5,
      );
      expect(contrastRatio(c['fg-muted'], c['surface-3']), `${mode} fg-muted on surface-3`).toBeGreaterThanOrEqual(4.5);
      // cue-ui's own default for an active item and a pressed segment: accent ink on accent-soft, the accent at 14%.
      for (const ground of ['bg', 'surface-1'] as const) {
        const soft14 = over(c.accent, c[ground], 0.14);
        expect(contrastRatio(c.accent, soft14), `${mode} accent on accent-soft over ${ground}`).toBeGreaterThanOrEqual(
          4.5,
        );
      }
    }
    expect(soft.colors.light?.accent.toLowerCase()).toBe('#4c52d3');
    expect(soft.colors.light?.['fg-subtle'].toLowerCase()).toBe('#686871');
    expect(soft.colors.dark['fg-subtle'].toLowerCase()).toBe('#8e8e97');
  });

  it("is painted by the package's stylesheet, after the library's, and the app keeps no copy of its own", () => {
    const imports = [...read('styles.css').matchAll(/^@import "([^"]+)";/gm)].map((match) => match[1]);
    expect(imports).toEqual([
      'tailwindcss',
      '@cueplusplus/ui/styles.css',
      // The elements family's motion and shimmer, for Describe it's conversation (0.37 round 4); no theme's paint.
      '@cueplusplus/ui/elements.css',
      '@cueplusplus/theme-cue/theme.css',
      '@cueplusplus/theme-terminal/theme.css',
      '@cueplusplus/theme-soft/theme.css',
      './soft.css',
      './fonts.css',
    ]);
    expect(packageFile('@cueplusplus/theme-soft', 'theme.css')).toContain('[data-theme="soft"]');
    // 0.34.0 adds no rung or pairing of soft's own, so its variants stylesheet is empty and is not imported.
    expect(packageFile('@cueplusplus/theme-soft', 'variants.css').trim()).toBe('');
    expect(existsSync(join(SRC, 'themes'))).toBe(false);
  });
});

describe('a toggle at rest', () => {
  it('is drawn as a button, with an edge, in every theme: one token in the app, never a class per use', () => {
    // The owner's second look at 0.37 round 3: beside a pressed toggle, one at rest read as plain text.
    const styles = read('styles.css').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(declared(styles, '[data-theme]')).toEqual(['--cue-style-toggle-edge']);
    expect(styles).toContain('--cue-style-toggle-edge: var(--cue-border-strong);');
    // Declared where the theme is, as the library's reset of the style names is: on the same element, later, it wins.
    expect(packageFile('@cueplusplus/tokens', 'dist/axes.css')).toMatch(
      /\[data-style\] \{[^}]*--cue-style-toggle-edge: initial;/,
    );
  });
});

describe('a seam that resizes a pane', () => {
  /** The body of the rule in `css` whose selector list is exactly `selector`, its declarations one per line. */
  const rule = (css: string, selector: string): string => {
    const at = css.indexOf(`${selector} {`);
    expect(at, `a rule for ${selector}`).toBeGreaterThan(-1);
    return css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at)).trim();
  };
  const styles = () => read('styles.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const SEAM = '[data-slot="pane-seam"]';
  const RAIL = '[data-slot="app-shell-sidebar"][data-collapsed]';

  it("hooks cue-ui's PaneSeam by the slot, the orientation and the drag it stamps", () => {
    // The rules below are dead if the library stops stamping these: hold it to them.
    const seam = packageFile('@cueplusplus/ui', 'dist/layout/pane-seam.js');
    expect(seam).toContain('"data-slot": "pane-seam"');
    expect(seam).toContain('"data-orientation": orientation');
    expect(seam).toContain('"data-dragging": dragging || void 0');
  });

  it('is a one-pixel line at rest, with a wider reach for the pointer either side of it', () => {
    // The owner's third look at 0.37 round 3: "very thick, so we need them very thin".
    const css = styles();
    expect(rule(css, SEAM)).toContain('background-color: var(--cue-border);');
    expect(rule(css, `${SEAM}[data-orientation="vertical"]`)).toBe('width: var(--cue-border-width);');
    expect(rule(css, `${SEAM}[data-orientation="horizontal"]`)).toBe('height: var(--cue-border-width);');
    expect(rule(css, `${SEAM}[data-orientation="vertical"]::before`)).toBe(
      'inset-inline: calc(-1 * var(--cue-space-1));',
    );
    expect(rule(css, `${SEAM}[data-orientation="horizontal"]::before`)).toBe(
      'inset-block: calc(-1 * var(--cue-space-1));',
    );
    // The reach is drawn over the panes' edges, so the seam sits above them.
    expect(rule(css, SEAM)).toContain('z-index: 1;');
  });

  it('takes a faint highlight on hover and while dragged, and shows its grip then and on keyboard focus', () => {
    const css = styles();
    expect(rule(css, `${SEAM}:hover,\n${SEAM}[data-dragging]`)).toBe(
      'background-color: color-mix(in oklab, var(--cue-accent) 50%, var(--cue-border));',
    );
    // The grip: a short pill at the line's middle, hidden at rest.
    const grip = rule(css, `${SEAM}::after`);
    expect(grip).toContain('opacity: 0;');
    expect(grip).toContain('border-radius: var(--cue-radius-full);');
    expect(grip).toContain('pointer-events: none;');
    expect(rule(css, `${SEAM}[data-orientation="vertical"]::after`)).toBe(
      'width: var(--cue-space-1);\n  height: var(--cue-space-6);',
    );
    expect(rule(css, `${SEAM}:is(:hover, :focus-visible, [data-dragging])::after`)).toBe('opacity: 1;');
    // Focus is seen: the line in the focus colour, the grip ringed, where a ring around one pixel could not be.
    expect(rule(css, `${SEAM}:focus-visible`)).toBe('outline: none;\n  background-color: var(--cue-focus);');
    expect(rule(css, `${SEAM}:focus-visible::after`)).toContain(
      'outline: var(--cue-style-focus-width, var(--cue-focus-ring)) solid var(--cue-focus);',
    );
  });

  it('respects reduced motion, and paints every value from a token', () => {
    const css = styles();
    const motion = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(motion).toContain(`${SEAM},\n  ${SEAM}::after {\n    transition: none;`);
    // Every rule of the seam's: no colour and no length of its own.
    const seamRules = css.slice(css.indexOf(`${SEAM} {`), css.indexOf(RAIL));
    expect(seamRules).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|\d+px/i);
  });
});

describe('the sidebar folded to its icon rail', () => {
  /** The body of the rule in `css` whose selector is exactly `selector`. */
  const rule = (css: string, selector: string): string => {
    const at = css.indexOf(`${selector} {`);
    expect(at, `a rule for ${selector}`).toBeGreaterThan(-1);
    return css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at)).trim();
  };
  const styles = () => read('styles.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const RAIL = '[data-slot="app-shell-sidebar"][data-collapsed]';

  it("hooks cue-ui's shell sidebar and its sections, items and badges by the slots they stamp", () => {
    // The rules below are dead if the library stops stamping these: hold it to them.
    const sidebar = packageFile('@cueplusplus/ui', 'dist/layout/sidebar.js');
    expect(sidebar).toContain('"data-collapsed": collapsed ? "" : void 0');
    for (const slot of ['sidebar-section', 'sidebar-item', 'sidebar-item-badge'])
      expect(sidebar).toContain(`"data-slot": "${slot}"`);
    expect(packageFile('@cueplusplus/ui', 'dist/chrome/app-shell.js')).toContain('"data-slot": "app-shell-sidebar"');
  });

  it('makes each section a square of its row height with the icon in the middle, centred in the rail', () => {
    // The owner's third look at 0.37 round 3: the rail's items kept a named row's width and padding, the icons off its
    // middle and the selected ground a wide bar.
    const css = styles();
    expect(rule(css, `${RAIL} [data-slot="sidebar-section"]`)).toBe('align-items: center;\n  padding-inline: 0;');
    expect(rule(css, `${RAIL} [data-slot="sidebar-item"]`)).toBe(
      'width: var(--cue-control-md);\n  justify-content: center;\n  padding-inline: 0;',
    );
    // A badge is laid over the square's corner, so it is seen and widens nothing.
    const badge = rule(css, `${RAIL} [data-slot="sidebar-item-badge"]`);
    expect(badge).toContain('display: flex;');
    expect(badge).toContain('position: absolute;');
    expect(badge).toContain('pointer-events: none;');
    expect(css.slice(css.indexOf(RAIL))).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|\d+px/i);
  });

  it('is as wide as a square with the same space either side, in tokens', () => {
    expect(RAIL_WIDTH).toBe('calc(var(--cue-control-md) + 2 * var(--cue-space-3) + var(--cue-border-width))');
  });
});

describe('the soft look', () => {
  it("wears cue-ui's soft style set, the inter pairing and the glaze pack, and is what the app opens on", () => {
    expect(LOOKS.soft).toEqual({ styleSet: 'soft', font: 'inter', paint: 'glaze' });
    expect(THEME_DEFAULTS).toEqual({
      theme: 'soft',
      density: 'normal',
      mode: 'system',
      styleSet: 'soft',
      font: 'inter',
      paint: 'glaze',
    });
  });

  it('gives cue and terminal the system pairing and the library default set and pack, never the soft ones', () => {
    for (const theme of ['cue', 'terminal'] as const) {
      expect(LOOKS[theme], theme).toEqual({ styleSet: DEFAULT_STYLE_SET, font: 'system', paint: DEFAULT_PAINT });
      expect(LOOKS[theme].styleSet).not.toBe('soft');
      expect(LOOKS[theme].paint).not.toBe('glaze');
    }
    // A stored axis left out falls back to the defaults, which are soft's, so "none" has to be a stored value.
    expect([DEFAULT_STYLE_SET, DEFAULT_PAINT]).toEqual(['console', 'none']);
  });

  it('is what the pre-paint script falls back to, under a key no earlier version wrote', () => {
    const script = prepaintSource();
    expect(STORAGE_KEY).toBe('agent-comms.look.v2');
    expect(script).toContain('var k="agent-comms.look.v2"');
    expect(script).toContain('var T=["soft","cue","terminal"]');
    expect(script).toContain(':"soft")');
    expect(script).toContain('a.d.indexOf("normal")>-1?"normal"');
    expect(script).toContain('a.f.indexOf("inter")>-1?"inter"');
    expect(script).toContain('s.style:"soft"');
    expect(script).toContain('s.paint:"glaze"');
  });

  it("keeps only what cue-ui's soft set and glaze pack leave unset, scoped to soft", () => {
    const kept = read('soft.css').replace(/\/\*[\s\S]*?\*\//g, '');
    const selectors = [...kept.matchAll(/([^{}]+)\{/g)].flatMap((match) => (match[1] ?? '').split(','));
    expect(selectors.length).toBeGreaterThan(0);
    for (const selector of selectors) expect(selector.trim(), selector).toMatch(/^\[data-theme="soft"\](?:\s|$)/);
    const names = declared(`\n${kept.trim()}`, '[data-theme="soft"]');
    expect(names.length).toBeGreaterThan(0);
    // Each kept name is one cue-ui does not declare for this look: when its set or pack does, the name goes from here.
    const axes = packageFile('@cueplusplus/tokens', 'dist/axes.css');
    const library = new Set([...declared(axes, '[data-style="soft"]'), ...declared(axes, '[data-paint="glaze"]')]);
    expect(names.filter((name) => library.has(name))).toEqual([]);
  });

  it("bundles the inter pairing's two faces, and names Inter's variable family for the pairing to read", () => {
    expect(FONT_PAIRINGS.inter.faces).toEqual(['--cue-face-inter', '--cue-face-ibm-plex-mono']);
    const fonts = read('fonts.css');
    const imports = [...fonts.matchAll(/^@import "([^"]+)";/gm)].map((match) => match[1]);
    expect(imports).toEqual([
      '@fontsource-variable/inter',
      '@fontsource/ibm-plex-mono/400',
      '@fontsource/ibm-plex-mono/500',
    ]);
    const family = /font-family:\s*'([^']+)'/.exec(packageFile('@fontsource-variable/inter', 'index.css'))?.[1];
    expect(family).toBe('Inter Variable');
    expect(fonts).toContain(`--cue-face-inter: "${family}";`);
    // IBM Plex Mono's family is the pairing's own fallback name, so it needs no property of its own.
    expect(packageFile('@fontsource/ibm-plex-mono', '400.css')).toContain("font-family: 'IBM Plex Mono'");
    expect(FONT_PAIRINGS.inter.mono).toBe('IBM Plex Mono');
  });
});
