import { type RenderResult, render } from '@testing-library/react';
import { StrictMode } from 'react';
import type { Screen } from '../copy.ts';
import type { Bridge } from '../ipc.ts';
import { Root } from '../Root.tsx';

/**
 * The whole app on `bridge`, opening on `screen` (Overview by default): without StrictMode, unless `strict` mounts it as
 * a dev build does (`main.tsx` wraps it in StrictMode: effects mount, unmount and mount again).
 */
export function renderApp(bridge: Bridge, options: { screen?: Screen; strict?: boolean } = {}): RenderResult {
  const root = <Root bridge={bridge} initialScreen={options.screen} />;
  return render(options.strict === true ? <StrictMode>{root}</StrictMode> : root);
}
