/**
 * The menu button for sort and filters (screens rework design 2026-11-16, §5): one 28 px button that opens a menu of
 * choices under their captions, each with its count, the chosen ones ticked. Worded, it is labelled by its choice and cut
 * with an ellipsis where the row has no room ("Acme (Slack) · Handled by an agent"), its count after; as an icon (`icon`)
 * it is square and never shrinks, dotted while a choice in it is set.
 */
import { Button, DropdownMenu, IconButton, Tooltip } from '@cueplusplus/ui';
import { ChevronDown } from 'lucide-react';
import type { ElementType } from 'react';

/** One choice in the menu. */
export interface MenuChoice {
  readonly id: string;
  readonly label: string;
  /** How many it holds, at the item's end. */
  readonly count?: number | undefined;
  /** The count in the warning's ink: something in it waits for the person. */
  readonly warn?: boolean | undefined;
  /** Ticked: it is chosen. */
  readonly checked?: boolean | undefined;
  /** An action rather than a choice (Clear filters): never ticked. */
  readonly action?: boolean | undefined;
}

/** A group of choices, under its caption; a group without one is set apart by a line. */
export interface MenuGroup {
  readonly caption?: string | undefined;
  readonly items: readonly MenuChoice[];
}

/** An action's blank where a choice's tick would be, so its words line up with the choices'. */
function TickPlace({ className }: { className?: string }) {
  return <span aria-hidden="true" className={className} />;
}

function Count({ choice }: { choice: MenuChoice }) {
  if (choice.count === undefined) return null;
  return (
    <span
      data-slot="menu-count"
      className={`shrink-0 text-(length:--cue-text-label) tabular-nums ${choice.warn === true ? 'font-semibold text-warn' : 'text-fg-subtle'}`}
    >
      {choice.count}
    </span>
  );
}

export function MenuButton({
  label,
  count,
  ariaLabel,
  icon,
  dot = false,
  fill = false,
  groups,
  onPick,
  align = 'start',
}: {
  /** The button's words: its choice. None with `icon`. */
  label?: string | undefined;
  /** How many the choice shows, after the words. */
  count?: number | undefined;
  /** The button's name for a screen reader and on hover. */
  ariaLabel: string;
  /** An icon in place of words (sort, filters). */
  icon?: ElementType | undefined;
  /** Dotted: a choice in it is set. */
  dot?: boolean;
  /** Takes the room the row leaves it, and cuts its words past that. */
  fill?: boolean;
  groups: readonly MenuGroup[];
  onPick: (id: string) => void;
  align?: 'start' | 'end';
}) {
  const trigger =
    icon === undefined ? (
      <Button
        variant="secondary"
        size="sm"
        aria-label={ariaLabel}
        title={label}
        data-slot="menu-button"
        className={`min-w-0 justify-start gap-(--cue-space-2) ${fill ? 'flex-1' : 'max-w-full shrink'}`}
      >
        <span data-slot="menu-button-label" className="min-w-0 truncate">
          {label}
        </span>
        {count === undefined ? null : (
          <span data-slot="menu-button-count" className="shrink-0 font-normal text-fg-subtle tabular-nums">
            {count}
          </span>
        )}
        <ChevronDown aria-hidden="true" className="ml-auto size-icon-sm shrink-0 text-fg-subtle" />
      </Button>
    ) : (
      <IconButton
        aria-label={ariaLabel}
        icon={icon}
        size="sm"
        variant="ghost"
        data-slot="menu-button"
        data-dot={dot ? '' : undefined}
        className={`relative shrink-0 ${dot ? 'after:absolute after:top-(--cue-space-1) after:right-(--cue-space-1) after:size-1.5 after:rounded-full after:bg-accent' : ''}`}
      />
    );
  return (
    <DropdownMenu.Root>
      {icon === undefined ? (
        <DropdownMenu.Trigger render={trigger} />
      ) : (
        // An icon is named on hover too; worded, its words are its name.
        <Tooltip.Root>
          <Tooltip.Trigger render={<DropdownMenu.Trigger render={trigger} />} />
          <Tooltip.Content>{ariaLabel}</Tooltip.Content>
        </Tooltip.Root>
      )}
      <DropdownMenu.Content align={align} className="min-w-56 max-w-80">
        {groups.map((group, index) => (
          <DropdownMenu.Group key={group.caption ?? `group-${index}`}>
            {index > 0 && group.caption === undefined ? <DropdownMenu.Separator /> : null}
            {group.caption === undefined ? null : <DropdownMenu.Label>{group.caption}</DropdownMenu.Label>}
            {group.items.map((choice) =>
              choice.action === true ? (
                <DropdownMenu.Item key={choice.id} icon={TickPlace} onClick={() => onPick(choice.id)}>
                  {choice.label}
                </DropdownMenu.Item>
              ) : (
                <DropdownMenu.CheckboxItem
                  key={choice.id}
                  data-choice={choice.id}
                  closeOnClick
                  checked={choice.checked === true}
                  onCheckedChange={() => onPick(choice.id)}
                >
                  <span className="flex min-w-0 flex-1 items-center gap-(--cue-space-3)">
                    <span className="min-w-0 flex-1 truncate" title={choice.label}>
                      {choice.label}
                    </span>
                    <Count choice={choice} />
                  </span>
                </DropdownMenu.CheckboxItem>
              ),
            )}
          </DropdownMenu.Group>
        ))}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );
}
