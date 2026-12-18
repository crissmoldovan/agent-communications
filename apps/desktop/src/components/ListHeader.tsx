/**
 * The list header's controls (screens rework design 2026-11-16, L2; boards `messages.html`, `people.html`,
 * `approvals.html`): under the list's title, one row of fixed 28 px controls that never shrink. Search is an icon that
 * expands over the row (or a field, where there is room); one menu button combines where (all, a channel, an account)
 * and show (the views, with their counts), labelled by its choice and cut with an ellipsis ("Slack · Waiting"); at most
 * two icon buttons. Any further filter goes behind a filter icon, dotted while one is set.
 *
 * The title itself is the screen's (`ScreenFrame`), drawn at the list's top by `ListDetail`.
 */
import { IconButton, Input } from '@cueplusplus/ui';
import { Filter, Search, WandSparkles, X } from 'lucide-react';
import { type ElementType, type ReactNode, useEffect, useRef } from 'react';
import { IconTip } from './IconTip.tsx';
import { MenuButton, type MenuGroup } from './MenuButton.tsx';

/**
 * Discover's one icon, wherever a screen's list head offers it (People, Projects, Workflows) and on their empty pages: the
 * same act, the same mark (the owner, 2026-11-23: the person-with-a-lens and the two-arrows icons were "not good"; of the
 * board `discover-icons.html`'s eight, "8 wand").
 */
export const DISCOVER_ICON: ElementType = WandSparkles;

export const LIST_HEADER_COPY = {
  clearSearch: 'Clear the search',
  filters: 'Filters',
  filtersSet: 'Filters, some set',
} as const;

/**
 * The one row of controls (L2): every control in it is 28 px tall, and none but the menu gives way. While the search is
 * open (`searching`), it covers the row alone.
 */
export function ListControls({
  search,
  searching = false,
  children,
}: {
  /** The search: an icon (`ListSearch`) before the other controls, or the field over the row while it is open. */
  search?: ReactNode;
  /** The search is open: it takes the whole row, and the other controls wait behind it. */
  searching?: boolean;
  children?: ReactNode;
}) {
  return (
    <div
      data-slot="list-controls"
      data-searching={searching ? '' : undefined}
      className="flex h-control-sm min-w-0 flex-nowrap items-center gap-(--cue-space-2)"
    >
      {search}
      {searching ? null : children}
    </div>
  );
}

/**
 * One of the row's icon buttons: 28 px, never shrinking, named on hover and to a screen reader. `pressed` marks a
 * switch that is on (Group into threads); `dot` marks a filter that is set.
 */
export function ListIconButton({
  label,
  icon,
  pressed,
  dot = false,
  disabled = false,
  onClick,
}: {
  label: string;
  icon: ElementType;
  pressed?: boolean | undefined;
  dot?: boolean;
  disabled?: boolean;
  onClick?: (() => void) | undefined;
}) {
  return (
    <IconTip label={label}>
      <IconButton
        aria-label={label}
        {...(pressed === undefined ? {} : { 'aria-pressed': pressed })}
        data-slot="list-icon"
        data-pressed={pressed === true ? '' : undefined}
        data-dot={dot ? '' : undefined}
        icon={icon}
        size="sm"
        variant="ghost"
        disabled={disabled}
        className={`relative shrink-0 ${pressed === true ? 'bg-(--cue-accent-soft) text-accent' : ''} ${
          dot
            ? 'after:absolute after:top-(--cue-space-1) after:right-(--cue-space-1) after:size-1.5 after:rounded-full after:bg-accent'
            : ''
        }`}
        onClick={onClick}
      />
    </IconTip>
  );
}

/**
 * The list's search: an icon that opens a field over the row (`open`), or, with `wide`, the field itself where there is
 * room. The field asks on Return (`onSubmit`); emptying it, or its ×, clears what was asked and closes it.
 */
export function ListSearch({
  label,
  placeholder,
  value,
  onValueChange,
  onSubmit,
  open,
  onOpenChange,
  wide = false,
  submit,
}: {
  /** The field's and the icon's name: "Search these messages". */
  label: string;
  placeholder?: string | undefined;
  value: string;
  onValueChange: (value: string) => void;
  /** Return in the field. */
  onSubmit?: ((value: string) => void) | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** A field always, where the row has room for it; never an icon. */
  wide?: boolean;
  /** A button after the field, inside the row (Ask's Ask). */
  submit?: ReactNode;
}) {
  const field = useRef<HTMLInputElement | null>(null);
  const shown = wide || open;
  // Opened from its icon, the field takes the focus at once.
  useEffect(() => {
    if (open && !wide) field.current?.focus();
  }, [open, wide]);
  if (!shown) {
    return <ListIconButton label={label} icon={Search} onClick={() => onOpenChange(true)} />;
  }
  const clear = () => {
    onValueChange('');
    onSubmit?.('');
    if (!wide) onOpenChange(false);
  };
  return (
    <form
      data-slot="list-search"
      className="flex h-control-sm min-w-0 flex-1 items-center gap-(--cue-space-2)"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit?.(value.trim());
      }}
    >
      <div className="relative flex min-w-0 flex-1 items-center">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute left-(--cue-space-3) size-icon-sm text-fg-subtle"
        />
        <Input
          ref={field}
          className="min-w-0 flex-1 pl-(--cue-space-7)"
          type="search"
          size="sm"
          aria-label={label}
          {...(placeholder === undefined ? {} : { placeholder })}
          value={value}
          spellCheck={false}
          autoComplete="off"
          onKeyDown={(event) => {
            if (event.key === 'Escape' && !wide) {
              event.preventDefault();
              clear();
            }
          }}
          onValueChange={(next: string) => {
            onValueChange(next);
            if (next.trim() === '') onSubmit?.('');
          }}
        />
        {value === '' && wide ? null : (
          <IconButton
            aria-label={LIST_HEADER_COPY.clearSearch}
            icon={X}
            size="sm"
            variant="ghost"
            className="absolute right-0 shrink-0"
            onClick={clear}
          />
        )}
      </div>
      {submit}
    </form>
  );
}

/** One of where's choices: All, a channel, an account. */
export interface WhereChoice {
  readonly id: string;
  readonly label: string;
  readonly count?: number | undefined;
  /** Its count in the warning's ink: one of its items waits for the person. */
  readonly warn?: boolean | undefined;
}

/** Where's choices, under their captions: the first group (All) has none. */
export interface WhereGroup {
  readonly caption?: string | undefined;
  readonly choices: readonly WhereChoice[];
}

/** One of show's views, with how many it holds. */
export interface ShowChoice {
  readonly id: string;
  readonly label: string;
  readonly count?: number | undefined;
  readonly warn?: boolean | undefined;
}

export const CHOICE_MENU_COPY = {
  where: 'Where',
  show: 'Show',
  /** The menu button's name for a screen reader: what it chooses, and what is chosen. */
  label: (chosen: string) => `Where and what to show: ${chosen}`,
} as const;

/**
 * The menu labelled by its choice (L2): where and show in one button, its label the place and, unless it is the first
 * view, the view ("Acme (Slack) · Handled by an agent"), cut with an ellipsis; then how many it shows. The menu lists
 * Where's groups, then Show under its caption, each with its count.
 */
export function ChoiceMenu({
  where,
  whereCurrent,
  onWhere,
  show,
  showCurrent,
  onShow,
  count,
  whereCaption = CHOICE_MENU_COPY.where,
}: {
  where: readonly WhereGroup[];
  whereCurrent: string;
  onWhere: (id: string) => void;
  /** The views; none (or one), and the menu offers where alone. */
  show?: readonly ShowChoice[] | undefined;
  showCurrent?: string | undefined;
  onShow?: ((id: string) => void) | undefined;
  /** How many the list shows with this choice; nothing while it is not known. */
  count?: number | null | undefined;
  /** The first group's caption: Where. */
  whereCaption?: string | undefined;
}) {
  const places = where.flatMap((group) => group.choices);
  const place = places.find((choice) => choice.id === whereCurrent) ?? places[0];
  const views = show ?? [];
  const view = views.find((choice) => choice.id === showCurrent);
  const first = views[0];
  const label = [place?.label, view !== undefined && view.id !== first?.id ? view.label : undefined]
    .filter((each): each is string => each !== undefined)
    .join(' · ');
  const groups: MenuGroup[] = [
    ...where.map((group, index) => ({
      caption: group.caption ?? (index === 0 ? whereCaption : undefined),
      items: group.choices.map((choice) => ({
        id: `where:${choice.id}`,
        label: choice.label,
        count: choice.count,
        warn: choice.warn,
        checked: choice.id === place?.id,
      })),
    })),
    ...(views.length < 2
      ? []
      : [
          {
            caption: CHOICE_MENU_COPY.show,
            items: views.map((choice) => ({
              id: `show:${choice.id}`,
              label: choice.label,
              count: choice.count,
              warn: choice.warn,
              checked: choice.id === (view?.id ?? first?.id),
            })),
          },
        ]),
  ];
  return (
    <MenuButton
      fill
      label={label}
      count={count ?? undefined}
      ariaLabel={CHOICE_MENU_COPY.label(label)}
      groups={groups}
      onPick={(id) => {
        if (id.startsWith('where:')) onWhere(id.slice('where:'.length));
        else if (id.startsWith('show:')) onShow?.(id.slice('show:'.length));
      }}
    />
  );
}

/**
 * Filters beyond where and show (L2), behind one icon that is dotted while any is set: the menu's contents are the
 * screen's own.
 */
export function FilterMenu({
  groups,
  onPick,
  set,
}: {
  groups: readonly MenuGroup[];
  onPick: (id: string) => void;
  /** A filter is set: the icon is dotted. */
  set: boolean;
}) {
  return (
    <MenuButton
      icon={Filter}
      ariaLabel={set ? LIST_HEADER_COPY.filtersSet : LIST_HEADER_COPY.filters}
      dot={set}
      groups={groups}
      onPick={onPick}
    />
  );
}
