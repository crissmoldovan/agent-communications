import { useEffect, useState } from 'react';
import type { Loadable } from '../data.tsx';

/** When a read last answered, or null until it has: an account's details say when it was checked. */
export function useReadAt(result: Loadable<unknown>): Date | null {
  const [at, setAt] = useState<Date | null>(null);
  useEffect(() => {
    if (result.state === 'ready') setAt(new Date());
  }, [result]);
  return at;
}
