/**
 * An icon button's name on hover and on focus, besides its own `aria-label` for a screen reader: an icon in place of a
 * worded button says what it does when the pointer or the keyboard reaches it (the owner, 2026-11-14: Ask about past
 * messages "should be like an icon next to the messages").
 */
import { Tooltip } from '@cueplusplus/ui';
import type { ReactElement } from 'react';

export function IconTip({ label, children }: { label: string; children: ReactElement }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger render={children} />
      <Tooltip.Content>{label}</Tooltip.Content>
    </Tooltip.Root>
  );
}
