import type { AppOriginQuestion, DesktopOrigin, desktopAppOrigin } from '@agentcomms/core';

export type StartedApp = 'agent-comms' | 'session-board';
export const MAY: string;
export function startedBy(
  app: StartedApp,
  check: typeof desktopAppOrigin,
  stop?: () => Error,
): (question?: AppOriginQuestion) => Promise<DesktopOrigin>;
