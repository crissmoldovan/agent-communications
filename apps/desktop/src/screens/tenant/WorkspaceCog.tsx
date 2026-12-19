/**
 * The cog beside the switcher (screens rework design 2026-11-16, S1 and §4): it opens the settings of the workspace the
 * switcher shows — the screen `workspace`, with its own rail beside the sidebar — and, with All workspaces chosen,
 * Workspaces, every one of them. A dot on it says something is still left to set up there, by each workspace's own
 * rule (`set-up.ts`, the count its Set up part shows); its words are the button's, for a screen reader and on hover.
 * With an older core and no workspaces it opens every account, as the Workspace row did.
 */
import { Settings } from 'lucide-react';
import { useAppData } from '../../data.tsx';
import { useTenantView } from './TenantProvider.tsx';
import { useSetUpLeft } from './use-set-up.ts';

export const COG_COPY = {
  settings: (name: string) => `${name} settings`,
  workspaces: 'Workspaces',
  /** An older core, with no workspaces: the one page of every account. */
  noWorkspaces: 'Workspace settings',
  left: (count: number) => (count === 1 ? '1 to set up' : `${count} to set up`),
} as const;

export function WorkspaceCog({ active, onOpen }: { active: boolean; onOpen: () => void }) {
  const { installation } = useAppData();
  const present = installation.state === 'ready' ? installation.value.present : [];
  const { supported, current, view, tenants } = useTenantView();
  const all = view.kind === 'all';
  const left = useSetUpLeft(all ? tenants : current === null ? [] : [current], present);
  const name = !supported ? COG_COPY.noWorkspaces : all ? COG_COPY.workspaces : COG_COPY.settings(current?.label ?? '');
  const dot = left !== null && left > 0;
  const label = dot ? `${name} · ${COG_COPY.left(left)}` : name;
  return (
    <button
      type="button"
      data-slot="workspace-cog"
      aria-label={label}
      aria-current={active ? 'page' : undefined}
      title={label}
      onClick={onOpen}
      className={`relative flex size-(--cue-control-md) shrink-0 cursor-pointer items-center justify-center rounded-control border-0 transition-colors duration-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${
        active ? 'bg-(--cue-accent-soft) text-accent' : 'bg-transparent text-fg-muted hover:bg-surface-2 hover:text-fg'
      }`}
    >
      <Settings aria-hidden="true" className="size-icon-md" />
      {dot ? (
        <span
          aria-hidden="true"
          data-slot="workspace-cog-dot"
          className="absolute top-(--cue-space-1) right-(--cue-space-1) size-[0.4375rem] rounded-full bg-warn"
        />
      ) : null}
    </button>
  );
}
