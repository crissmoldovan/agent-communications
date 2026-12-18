/**
 * A row's More menu (owner feedback 2026-10-30): the things to do to one item of a list — duplicate it, switch it off,
 * remove it — behind a ⋯ button at the row's end, instead of buttons on the page. The button shows when the row is
 * hovered or holds the focus, and while its menu is open; it stays in the tab order, so a keyboard reaches it too. The
 * row it sits in carries the `group` class.
 */
import { DropdownMenu, IconButton } from '@cueplusplus/ui';
import { Ellipsis } from 'lucide-react';

export interface RowMenuItem {
  readonly label: string;
  readonly onSelect: () => void;
  /** A destructive item: removing or deleting. */
  readonly danger?: boolean;
  readonly disabled?: boolean;
}

/** A line between groups of items. */
export const SEPARATOR = 'separator';

export function RowMenu({
  label,
  items,
  always = false,
}: {
  /** The button's name, for the item it acts on: "More for mail-subjects". */
  label: string;
  items: readonly (RowMenuItem | typeof SEPARATOR)[];
  /** Shown at rest too, as on an item's own page; a list row shows it on hover and focus. */
  always?: boolean;
}) {
  // A line only between two items: none at either end, and never two together.
  const lines = items.filter(
    (item, index) =>
      item !== SEPARATOR ||
      (index > 0 &&
        items.slice(0, index).some((before) => before !== SEPARATOR) &&
        items.slice(index + 1).some((after) => after !== SEPARATOR) &&
        items[index - 1] !== SEPARATOR),
  );
  if (lines.length === 0) return null;
  const visibility = always
    ? ''
    : 'opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 data-[popup-open]:opacity-100';
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        render={<IconButton size="sm" icon={Ellipsis} aria-label={label} data-slot="row-menu" className={visibility} />}
      />
      <DropdownMenu.Content align="end">
        {lines.map((item, index) =>
          item === SEPARATOR ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: the items are fixed for the row, in their order.
            <DropdownMenu.Separator key={`separator-${index}`} />
          ) : (
            <DropdownMenu.Item
              key={item.label}
              disabled={item.disabled}
              onClick={item.onSelect}
              {...(item.danger === true ? { tone: 'danger' as const } : {})}
            >
              {item.label}
            </DropdownMenu.Item>
          ),
        )}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );
}
