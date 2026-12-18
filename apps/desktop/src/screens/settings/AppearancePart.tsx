/**
 * Settings → Appearance (sub-navigation design T3, board `Settings`): the theme, light or dark, the typeface under soft,
 * the density, and a sample of how a list looks in what is chosen. It picks through `useAppearance`; it is the one place
 * to change them (the owner, 2026-11-13: no Appearance in the sidebar too). Everything is this Mac's: the provider
 * keeps it in local storage, and it changes at once. The part says none of that: Settings' help does (screen text
 * design 2026-11-13, T3), from `APPEARANCE_HELP`.
 */
import { DENSITIES, type Density } from '@cueplusplus/tokens';
import { Button, Panel, SegmentedControl } from '@cueplusplus/ui';
import type { Mode } from '@cueplusplus/ui/system';
import { type ReactNode, useId } from 'react';
import { useAppearance } from '../../components/AppearanceMenu.tsx';
import type { PageHelpSection } from '../../components/PageHelp.tsx';
import { PartHeading } from '../../components/PartHeading.tsx';
import { type AppTheme, SOFT_FACES, THEME_NAMES } from '../../theme.ts';
import { TenantMark } from '../tenant/Switcher.tsx';
import { TenantRow } from '../tenant/TenantRow.tsx';

/** The part's words, as the board has them. */
export const APPEARANCE_COPY = {
  title: 'Appearance',
  theme: 'Theme',
  themes: {
    soft: { name: 'Soft' },
    cue: { name: 'Black and white' },
    terminal: { name: 'Terminal' },
  } satisfies Record<AppTheme, { name: string }>,
  mode: 'Light or dark',
  modes: [
    { value: 'light', label: 'Light' },
    { value: 'dark', label: 'Dark' },
    { value: 'system', label: 'Same as this Mac' },
  ] satisfies readonly { value: Mode; label: string }[],
  typeface: 'Typeface',
  density: 'Density',
  densities: {
    'ultra-compact': { name: 'Smallest' },
    compact: { name: 'Compact' },
    normal: { name: 'Normal' },
    large: { name: 'Large' },
    'ultra-large': { name: 'Largest' },
  } satisfies Record<Density, { name: string }>,
  sample: 'How it looks',
} as const;

/** What the part's choices mean, under its name in Settings' help: the part itself shows only the choices. */
export const APPEARANCE_HELP: PageHelpSection = {
  heading: APPEARANCE_COPY.title,
  lines: [
    'On this Mac only, and each choice changes the look at once.',
    'Soft is calm and rounded, the app’s own look. Black and white is sharper and denser. Terminal is monospaced, like a terminal.',
    'Density goes from Smallest, the most rows on screen for a big window, to Largest, the biggest text and controls. Normal is the app as it is today.',
  ],
};

/** The theme's name as the rail says it, or nothing for a theme this app does not offer. */
export function themeLabel(theme: string): string | undefined {
  return (THEME_NAMES as readonly string[]).includes(theme)
    ? APPEARANCE_COPY.themes[theme as AppTheme].name
    : undefined;
}

/** The mode a theme's swatch is drawn in: soft as the app opens on it, cue and terminal as they are worn. */
const SWATCH_MODE: Readonly<Record<AppTheme, 'light' | 'dark'>> = { soft: 'light', cue: 'dark', terminal: 'dark' };

/**
 * A theme's three colours — its ground, its accent and its raised surface — painted by the theme itself: the swatch is
 * stamped with the theme, so its tokens are that theme's, whichever is worn.
 */
function Swatch({ theme }: { theme: AppTheme }) {
  return (
    <span
      aria-hidden="true"
      data-theme={theme}
      data-mode={SWATCH_MODE[theme]}
      className="flex gap-(--cue-space-1) bg-transparent"
    >
      <span className="size-icon-md rounded-(--cue-space-1) border border-border bg-bg" />
      <span className="size-icon-md rounded-(--cue-space-1) bg-accent" />
      <span className="size-icon-md rounded-(--cue-space-1) border border-border bg-surface-3" />
    </span>
  );
}

/** One choice of the page: its name above what it offers. */
function Choice({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-(--cue-space-2)">
      <h3 id={id} className="font-semibold text-fg">
        {title}
      </h3>
      {children}
    </section>
  );
}

/** The two rows the board shows, made up, in what is chosen. */
function Sample() {
  return (
    <div
      inert
      data-slot="appearance-sample"
      className="flex flex-col gap-(--cue-space-1) rounded-surface bg-surface-2 p-(--cue-space-1)"
    >
      <TenantRow
        tile={<TenantMark tenant={{ word: 'acme', label: 'acme' }} large />}
        name="acme/gmail"
        sub="team@acme.example"
        chip={{ words: 'Working', tone: 'ok' }}
        actions={
          <Button size="sm" variant="ghost" tabIndex={-1}>
            Open ›
          </Button>
        }
      />
      <TenantRow
        tile={<TenantMark tenant={{ word: 'northwind', label: 'northwind' }} large />}
        name="northwind/slack"
        sub="Northwind · as Sam"
        chip={{ words: 'Sign in again', tone: 'warn' }}
        actions={
          <Button size="sm" variant="ghost" tabIndex={-1}>
            Open ›
          </Button>
        }
      />
    </div>
  );
}

export function AppearancePart() {
  const { theme, font, density, mode, pickTheme, pickFace, setDensity, setMode } = useAppearance();
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-(--cue-space-4)">
      <PartHeading id={headingId} title={APPEARANCE_COPY.title} />
      <Panel className="flex flex-col gap-(--cue-space-5) p-(--cue-space-4)">
        <Choice title={APPEARANCE_COPY.theme}>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(10.5rem,100%),1fr))] gap-(--cue-space-2)">
            {THEME_NAMES.map((name) => {
              const on = theme === name;
              const { name: label } = APPEARANCE_COPY.themes[name];
              return (
                <button
                  key={name}
                  type="button"
                  aria-pressed={on}
                  data-theme-choice={name}
                  onClick={() => pickTheme(name)}
                  className={`flex cursor-pointer flex-col items-start gap-(--cue-space-1) rounded-surface border-2 p-(--cue-space-3) text-left outline-none focus-visible:ring-2 focus-visible:ring-focus ${
                    on ? 'border-accent bg-(--cue-accent-soft)' : 'border-transparent bg-surface-2 hover:bg-surface-3'
                  }`}
                >
                  <Swatch theme={name} />
                  <span className="pt-(--cue-space-1) font-medium text-fg">{label}</span>
                </button>
              );
            })}
          </div>
        </Choice>
        <Choice title={APPEARANCE_COPY.mode}>
          <div>
            <SegmentedControl
              indicator
              aria-label={APPEARANCE_COPY.mode}
              items={APPEARANCE_COPY.modes}
              value={mode}
              onValueChange={(value) => setMode(value as Mode)}
            />
          </div>
        </Choice>
        {theme === 'soft' ? (
          <Choice title={APPEARANCE_COPY.typeface}>
            <div>
              <SegmentedControl
                indicator
                aria-label={APPEARANCE_COPY.typeface}
                items={SOFT_FACES.map((face) => ({ value: face.font, label: face.label }))}
                value={font}
                onValueChange={(value) => {
                  const face = SOFT_FACES.find((each) => each.font === value);
                  if (face !== undefined) pickFace(face.font);
                }}
              />
            </div>
          </Choice>
        ) : null}
        <Choice title={APPEARANCE_COPY.density}>
          <div>
            <SegmentedControl
              indicator
              aria-label={APPEARANCE_COPY.density}
              items={DENSITIES.map((level) => ({ value: level, label: APPEARANCE_COPY.densities[level].name }))}
              value={density}
              onValueChange={(value) => {
                const level = DENSITIES.find((each) => each === value);
                if (level !== undefined) setDensity(level);
              }}
            />
          </div>
        </Choice>
        <Choice title={APPEARANCE_COPY.sample}>
          <Sample />
        </Choice>
      </Panel>
    </section>
  );
}
