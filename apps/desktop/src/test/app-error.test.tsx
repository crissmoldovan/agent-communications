import { fireEvent, render, screen } from '@testing-library/react';
import { createContext, useContext } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { APP_ERROR_COPY, AppErrorBoundary } from '../components/AppErrorBoundary.tsx';
import { keptContext } from '../kept-context.ts';

/*
 * The window is never left blank (the owner, 2026-11-14: a hot reload in the live window left "no UI showing"): a
 * context stays the same object however often its module runs, and a screen that fails to draw leaves a Reload.
 */

afterEach(() => {
  vi.restoreAllMocks();
});

describe('a kept context', () => {
  it('is the same object each time its module asks for it by name, so a provider and its readers always meet', () => {
    const first = keptContext<string | null>('test-kept-once', null);
    const again = keptContext<string | null>('test-kept-once', null);
    expect(again).toBe(first);
    expect(first.displayName).toBe('test-kept-once');
    // A context made the plain way twice is two objects: a reader of the second never sees the first's provider.
    expect(createContext(null)).not.toBe(createContext(null));
    function Reader() {
      return <span>{useContext(again) ?? 'nothing'}</span>;
    }
    render(
      <first.Provider value="from the first">
        <Reader />
      </first.Provider>,
    );
    expect(screen.getByText('from the first')).toBeTruthy();
  });
});

describe('a screen that fails to draw', () => {
  it('leaves the window a short line, what went wrong as text, and Reload', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const reload = vi.fn();
    function Broken(): never {
      throw new Error('<img src=x> needs an AppDataProvider above it');
    }
    render(
      <AppErrorBoundary onReload={reload}>
        <Broken />
      </AppErrorBoundary>,
    );
    const shown = screen.getByRole('alert');
    expect(shown.textContent).toContain(APP_ERROR_COPY.title);
    expect(shown.textContent).toContain('<img src=x> needs an AppDataProvider above it');
    expect(shown.querySelector('img')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: APP_ERROR_COPY.reload }));
    expect(reload).toHaveBeenCalledOnce();
  });
});
