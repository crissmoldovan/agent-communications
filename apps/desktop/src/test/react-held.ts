/*
 * What React holds for a rendered tree, for the tests that prove a secret typed in the app is never in React's state
 * (the security reviews of phase 7a, LOW-2, and phase 7b, L5).
 */

/**
 * Every string React holds for what `container` renders, as far as a test can reach: each fiber's props and the state of
 * each of its hooks (and their queues), walked from the root, skipping DOM nodes and functions.
 */
export function heldByReact(container: HTMLElement): string[] {
  const key = Object.keys(container).find((name) => name.startsWith('__reactContainer$'));
  const root = key === undefined ? undefined : (container as unknown as Record<string, unknown>)[key];
  const found: string[] = [];
  const seen = new WeakSet<object>();
  const visit = (value: unknown, depth: number): void => {
    if (typeof value === 'string') {
      found.push(value);
      return;
    }
    if (typeof value !== 'object' || value === null || depth > 12) return;
    if (value instanceof Node || seen.has(value)) return;
    seen.add(value);
    for (const [name, inner] of Object.entries(value)) {
      // The fiber tree itself is walked below, one fiber at a time.
      if (name === 'return' || name === 'child' || name === 'sibling' || name === 'alternate' || name === 'stateNode')
        continue;
      visit(inner, depth + 1);
    }
  };
  const fibers: unknown[] = [root];
  const walked = new WeakSet<object>();
  while (fibers.length > 0) {
    const fiber = fibers.pop() as Record<string, unknown> | undefined;
    if (fiber === undefined || fiber === null || walked.has(fiber)) continue;
    walked.add(fiber);
    visit(fiber.memoizedProps, 0);
    visit(fiber.pendingProps, 0);
    visit(fiber.memoizedState, 0);
    visit(fiber.updateQueue, 0);
    fibers.push(fiber.child, fiber.sibling, fiber.alternate);
  }
  return found;
}
