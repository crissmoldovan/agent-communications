/**
 * The designer's palette (workflows design §11.3; the 0.37 layout §3): the editor's left pane, its full height and
 * scrolling on its own, outside React Flow, grouped as the prototype draws it. Each step is dragged onto the canvas —
 * `dragstart` puts its id on the drag's data, under the app's own type — or pressed, which adds it beside the last
 * column: the single-pointer way, for a keyboard or a trackpad that would rather not drag. Either way it arrives with no
 * arrows, to be wired and set.
 *
 * Folded, each step is its icon alone, with its name as its label and its tooltip; a narrower window folds it first.
 * While Claude Stream is off, the steps that need it are not offered (`paletteGroups`).
 */
import { IconButton } from '@cueplusplus/ui';
import {
  Bell,
  Clock,
  Columns2,
  FilePlus2,
  FileSearch,
  FolderGit2,
  FolderSearch,
  GitBranch,
  Hourglass,
  Inbox,
  type LucideIcon,
  MessageSquareText,
  MessagesSquare,
  PanelLeftClose,
  PanelLeftOpen,
  PencilLine,
  Play,
  Radio,
  Scale,
  Search,
  Send,
  Split,
  SquareCheck,
  TimerReset,
  Users,
  Webhook,
} from 'lucide-react';
import { EDITOR_LAYOUT_COPY } from '../../workflows/copy.ts';
import { PALETTE_MIME, paletteGroups } from '../../workflows/palette.ts';

export const PALETTE_COPY = {
  title: 'Steps',
  add: (label: string) => `Add ${label}`,
} as const;

/** Each palette item's icon, by its id: what a folded palette shows. */
const ICONS: Readonly<Record<string, LucideIcon>> = {
  condition: Split,
  judge: Scale,
  route: FolderSearch,
  team: Users,
  'find-issue': FileSearch,
  split: Columns2,
  'find-session': Search,
  'find-thread': MessagesSquare,
  'start-session': Play,
  worktree: FolderGit2,
  'deliver-session': Send,
  'linear-create': FilePlus2,
  'linear-update': PencilLine,
  'linear-comment': MessageSquareText,
  'linear-close': SquareCheck,
  queue: Inbox,
  webhook: Webhook,
  notify: Bell,
  raise: Radio,
  'wait-turn': Hourglass,
  'wait-free': TimerReset,
  'wait-time': Clock,
};

export function Palette({
  onAdd,
  disabled = false,
  folded = false,
  onFold,
  width = null,
  streamOff = false,
}: {
  onAdd: (id: string) => void;
  disabled?: boolean;
  /** Each step as its icon alone. */
  folded?: boolean;
  onFold?: (folded: boolean) => void;
  /** The pane's width in pixels, as its seam sets it; null for a folded palette's own. */
  width?: number | null;
  /** Claude Stream is off: its steps are left out. */
  streamOff?: boolean;
}) {
  return (
    <aside
      aria-label={PALETTE_COPY.title}
      data-folded={folded ? 'true' : undefined}
      style={width === null ? undefined : { width }}
      className={`flex min-h-0 shrink-0 flex-col gap-(--cue-space-3) overflow-y-auto bg-surface-1 ${folded ? 'items-center px-(--cue-space-1) py-(--cue-space-3)' : 'p-(--cue-space-3)'}`}
    >
      <div className={`flex items-start gap-(--cue-space-2) ${folded ? 'flex-col items-center' : ''}`}>
        {folded ? null : (
          <div className="flex min-w-0 flex-1 flex-col gap-(--cue-space-1)">
            <h3 className="font-semibold text-fg">{PALETTE_COPY.title}</h3>
          </div>
        )}
        {onFold === undefined ? null : (
          <IconButton
            icon={folded ? PanelLeftOpen : PanelLeftClose}
            aria-label={folded ? EDITOR_LAYOUT_COPY.unfoldSteps : EDITOR_LAYOUT_COPY.foldSteps}
            title={folded ? EDITOR_LAYOUT_COPY.unfoldSteps : EDITOR_LAYOUT_COPY.foldSteps}
            variant="ghost"
            size="sm"
            onClick={() => onFold(!folded)}
          />
        )}
      </div>
      {paletteGroups(streamOff).map((group) => (
        <section key={group.name} aria-label={group.name} data-palette-group={group.name}>
          {folded ? null : (
            <h4 className="pb-(--cue-space-1) font-medium text-(length:--cue-text-label) text-fg-subtle">
              {group.name}
            </h4>
          )}
          <ul className={`flex flex-col ${folded ? 'items-center gap-(--cue-space-1)' : ''}`}>
            {group.items.map((item) => {
              const Icon = ICONS[item.id] ?? GitBranch;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    draggable={!disabled}
                    disabled={disabled}
                    data-palette={item.id}
                    aria-label={PALETTE_COPY.add(item.label)}
                    title={folded ? item.label : undefined}
                    className={`flex cursor-grab items-center gap-(--cue-space-2) rounded-control text-left text-fg hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-50 ${folded ? 'size-control-lg justify-center' : 'w-full px-(--cue-space-2) py-(--cue-space-1)'}`}
                    onDragStart={(event) => {
                      event.dataTransfer.setData(PALETTE_MIME, item.id);
                      event.dataTransfer.effectAllowed = 'copy';
                    }}
                    onClick={() => onAdd(item.id)}
                  >
                    <Icon
                      aria-hidden="true"
                      className={`size-(--cue-icon-sm) shrink-0 ${item.tone === 'output' ? 'text-warn' : 'text-fg-subtle'}`}
                    />
                    {folded ? null : <span className="min-w-0 flex-1 truncate">{item.label}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </aside>
  );
}
