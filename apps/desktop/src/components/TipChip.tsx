/**
 * A status in a chip of one to three words, with what it means as its hover (screen text design 2026-11-13, T2): the
 * chip is focusable, its meaning shows on hover and on focus, and a screen reader hears it with the chip. The pattern
 * `TenantRow` uses for a row's chip, for a chip or a status that stands outside such a row.
 */
import { Chip, type ChipProps, Tooltip } from '@cueplusplus/ui';
import type { ReactNode } from 'react';
import { UntrustedText } from './UntrustedText.tsx';

/**
 * Anything short — a chip, a dot and its word — with what it means as its hover. Inside something that is itself a
 * button (a card that opens), it takes no focus of its own (`focusable={false}`): a button holds nothing focusable, and
 * a screen reader hears the meaning with the button's name.
 */
export function WithTip({
  tip,
  children,
  slot = 'tip',
  focusable = true,
}: {
  tip: string;
  children: ReactNode;
  slot?: string;
  focusable?: boolean;
}) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger
        render={<span />}
        {...(focusable ? { tabIndex: 0 } : {})}
        data-slot={slot}
        className="inline-flex items-center gap-(--cue-space-2) rounded-full focus-visible:outline-solid focus-visible:outline-[length:var(--cue-style-focus-width,var(--cue-focus-ring))] focus-visible:outline-(--cue-focus) focus-visible:outline-offset-1"
      >
        {children}
        <span className="sr-only">
          {'. '}
          <UntrustedText text={tip} />
        </span>
      </Tooltip.Trigger>
      <Tooltip.Content className="max-w-(--cue-measure-narrow)">
        <UntrustedText text={tip} />
      </Tooltip.Content>
    </Tooltip.Root>
  );
}

/** A chip with what it means as its hover; a plain chip where there is nothing more to say. */
export function TipChip({
  tip,
  focusable = true,
  children,
  ...chip
}: ChipProps & { tip: string | null | undefined; focusable?: boolean }) {
  const drawn = <Chip {...chip}>{children}</Chip>;
  return tip === null || tip === undefined || tip === '' ? (
    drawn
  ) : (
    <WithTip tip={tip} focusable={focusable}>
      {drawn}
    </WithTip>
  );
}
