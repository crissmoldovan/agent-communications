/**
 * A context that stays the same object when its module runs again. In the live window, a hot reload re-runs a module that
 * exports more than components (data.tsx, navigation.tsx…), and `createContext` there made a second context: the
 * provider already mounted kept the first, the screens read the second, and the window went blank with "useAppData
 * needs an AppDataProvider above it" (the owner, 2026-11-14). Kept by name for the page's life, a context is the same
 * object however often its module runs; a context holds no value of its own, so sharing it changes nothing else.
 */
import { type Context, createContext } from 'react';

const KEPT = Symbol.for('agentcomms.kept-contexts');

type Holder = { [KEPT]?: Map<string, Context<unknown>> };

export function keptContext<T>(name: string, initial: T): Context<T> {
  const holder = globalThis as Holder;
  holder[KEPT] ??= new Map();
  const found = holder[KEPT].get(name);
  if (found !== undefined) return found as Context<T>;
  const made = createContext<T>(initial);
  made.displayName = name;
  holder[KEPT].set(name, made as Context<unknown>);
  return made;
}
