/**
 * The switcher (design 2026-11-06-workspaces §12, the boards' sidebar): the current workspace at the sidebar's top, and
 * a menu of All workspaces and each one. Choosing only changes what the app shows. An older core draws nothing.
 *
 * With no list read yet and the read failed, it still draws the choice kept, by its word, and its menu offers Try again.
 */
import { DropdownMenu, Sidebar, useSidebar } from '@cueplusplus/ui';
import { ChevronDown, Plus, RefreshCw } from 'lucide-react';
import type { ComponentType } from 'react';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import type { Screen } from '../../copy.ts';
import { guardLeave } from '../../leave-guard.ts';
import { ALL_TENANTS, TENANT_PERSONAL, type TenantViewV1, tenantInitial } from '../../tenants.ts';
import { useTenantView } from './TenantProvider.tsx';

export const SWITCHER_COPY = {
  all: 'All workspaces',
  add: 'Add workspace',
  menu: 'Workspaces',
  change: (name: string) => `Workspace: ${name}. Change workspace`,
  tryAgain: 'Try again',
} as const;

/**
 * Each workspace keeps its colour from its word: the same in the sidebar and on its pages, whichever order they list. A
 * chip that names a workspace takes the same colour, as the adoption sheet's do.
 */
const TONES = [
  { tile: 'bg-accent text-accent-fg', chip: 'accent' },
  { tile: 'bg-ok text-accent-fg', chip: 'ok' },
  { tile: 'bg-info text-accent-fg', chip: 'info' },
] as const;
const QUIET = { tile: 'bg-surface-3 text-fg-muted', chip: 'neutral' } as const;

function toneOf(word: string | null): (typeof TONES)[number] | typeof QUIET {
  if (word === null || word === TENANT_PERSONAL) return QUIET;
  const sum = [...word].reduce((total, char) => total + (char.codePointAt(0) ?? 0), 0);
  return TONES[sum % TONES.length] ?? QUIET;
}

/** The tone of a chip that names a workspace: its tile's colour. */
export function tenantChipTone(word: string): 'accent' | 'ok' | 'info' | 'neutral' {
  return toneOf(word).chip;
}

/** A workspace's tile: its label's first letter on its colour. All's is a quiet star. */
export function TenantMark({
  tenant,
  large = false,
}: {
  tenant: Pick<TenantViewV1, 'word' | 'label'> | null;
  large?: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      data-slot="tenant-mark"
      className={`flex shrink-0 items-center justify-center rounded-control font-semibold ${
        large ? 'size-control-md text-(length:--cue-text-ui)' : 'size-icon-md text-(length:--cue-text-micro)'
      } ${toneOf(tenant?.word ?? null).tile}`}
    >
      {tenant === null ? '∗' : tenantInitial(tenant)}
    </span>
  );
}

/** A label as it reads: case, accents, spaces and punctuation set aside. */
function skeleton(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]/gu, '');
}

/**
 * Whether the sidebar's top shows a workspace's word beside its label (S3: only when two names clash). It does when the
 * label reads as another workspace's label or word, when it is empty, and whenever it has a letter outside plain Latin,
 * which may pass for one that is (`Рersonal` with a Cyrillic Р). The menu that chooses one shows the word always.
 */
export function wordNeeded(
  tenant: Pick<TenantViewV1, 'word' | 'label'>,
  tenants: readonly Pick<TenantViewV1, 'word' | 'label'>[],
): boolean {
  if (tenant.label === tenant.word) return false;
  const mine = skeleton(tenant.label);
  if (mine === '' || /[^a-z0-9]/.test(mine)) return true;
  return tenants.some(
    (other) => other.word !== tenant.word && (skeleton(other.label) === mine || skeleton(other.word) === mine),
  );
}

/**
 * A workspace's name wherever one is chosen: its label, which anybody may have written and which can copy another's, and
 * its word beside it when the two differ. Nothing else tells `RGC` on rgc from `RGC` on rgc-pay. `showWord` narrows that
 * where room is short and the label alone is unique (`wordNeeded`).
 */
export function TenantChoice({
  tenant,
  showWord = tenant.label !== tenant.word,
}: {
  tenant: Pick<TenantViewV1, 'word' | 'label'>;
  showWord?: boolean;
}) {
  // One line, cut with an ellipsis (S3): the text keeps its line breaks elsewhere, which here wrapped a long name onto
  // four lines past the sidebar's top (screen audit 2026-11-16), so nowrap is held for all of it.
  return (
    <span className="flex min-w-0 items-baseline gap-(--cue-space-2)">
      <span data-slot="tenant-label" className="min-w-0 truncate [&_*]:whitespace-nowrap">
        <UntrustedText text={tenant.label} />
      </span>{' '}
      {showWord ? (
        <span data-slot="tenant-word" className="shrink-0 font-mono text-(length:--cue-text-label) text-fg-subtle">
          <UntrustedText text={tenant.word} />
        </span>
      ) : null}
    </span>
  );
}

export function Switcher({ onScreen }: { onScreen?: ((screen: Screen) => void) | undefined } = {}) {
  const { view, choose, tenants, supported, current, openSection, status, reload } = useTenantView();
  const { collapsed } = useSidebar();
  // No list held and the read failed: drawn all the same, so the choice and a way to read again stay in reach.
  const unread = supported && status === 'unreadable';
  if (!supported || (tenants.length === 0 && !unread)) return null;
  // The choice kept, by its word, until a list says its label.
  const chosen = current ?? (view.kind === 'one' ? { word: view.word, label: view.word } : null);
  const name = chosen?.label ?? SWITCHER_COPY.all;
  const Mark: ComponentType = () => <TenantMark tenant={chosen} />;
  return (
    <Sidebar.Section data-tenant-switcher="">
      <DropdownMenu.Root>
        <DropdownMenu.Trigger
          render={
            <Sidebar.Item
              icon={Mark}
              aria-label={SWITCHER_COPY.change(name)}
              // The full name on hover, as one line may cut it.
              title={name}
              {...(collapsed
                ? {}
                : { badge: <ChevronDown aria-hidden="true" className="size-(--cue-icon-sm) text-fg-subtle" /> })}
            >
              <span className="block min-w-0 truncate font-medium text-fg [&_*]:whitespace-nowrap">
                {current === null ? (
                  <UntrustedText text={name} />
                ) : (
                  <TenantChoice tenant={current} showWord={wordNeeded(current, tenants)} />
                )}
              </span>
            </Sidebar.Item>
          }
        />
        <DropdownMenu.Content align="start" aria-label={SWITCHER_COPY.menu}>
          <DropdownMenu.CheckboxItem
            closeOnClick
            checked={view.kind === 'all'}
            onCheckedChange={() => guardLeave(() => choose(ALL_TENANTS))}
          >
            <span className="flex min-w-0 items-center gap-(--cue-space-2)">
              <TenantMark tenant={null} />
              {SWITCHER_COPY.all}
            </span>
          </DropdownMenu.CheckboxItem>
          {tenants.map((tenant) => (
            <DropdownMenu.CheckboxItem
              key={tenant.word}
              closeOnClick
              checked={view.kind === 'one' && view.word === tenant.word}
              onCheckedChange={() => guardLeave(() => choose({ kind: 'one', word: tenant.word }))}
            >
              <span className="flex min-w-0 items-center gap-(--cue-space-2)">
                <TenantMark tenant={tenant} />
                <TenantChoice tenant={tenant} />
              </span>
            </DropdownMenu.CheckboxItem>
          ))}
          {unread ? (
            <DropdownMenu.Item onClick={() => void reload()}>
              <span className="flex min-w-0 items-center gap-(--cue-space-2)">
                <RefreshCw aria-hidden="true" className="size-icon-md" />
                {SWITCHER_COPY.tryAgain}
              </span>
            </DropdownMenu.Item>
          ) : null}
          {onScreen === undefined ? null : (
            <>
              <DropdownMenu.Separator />
              <DropdownMenu.Item
                onClick={() =>
                  guardLeave(() => {
                    openSection({ kind: 'add' });
                    onScreen('workspace');
                  })
                }
              >
                <span className="flex min-w-0 items-center gap-(--cue-space-2)">
                  <Plus aria-hidden="true" className="size-icon-md" />
                  {SWITCHER_COPY.add}
                </span>
              </DropdownMenu.Item>
            </>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Root>
    </Sidebar.Section>
  );
}
