import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DESCRIBE_PART_ENV } from '@agentcomms/core';
import type { LaneWindowIdentity } from '../src/domain/lanes.ts';
import { announceWindow } from '../src/mcp/server.ts';

/*
 * A part of Describe it's gateway writes nothing (0.37.0 round 4, security review L5): the event service's MCP server,
 * started by that gateway, never tells the owner which window it is, so a Describe it turn is never registered as an
 * agent window a lane could be bound to. Any other start does, as before.
 */

const WINDOW = {
  kind: 'claude-code',
  sessionId: '6a0c3f1e-2b4d-4c5e-8f60-718293a4b5c6',
} as unknown as LaneWindowIdentity;

test('L5: a Describe part tells the owner nothing as it starts; any other start says which window it is', async () => {
  const asked: unknown[] = [];
  const whoami = (async (options: unknown) => {
    asked.push(options);
    return {} as never;
  }) as never;
  const windowFor = async () => WINDOW;
  assert.equal(announceWindow({ stateDir: '/state', env: { [DESCRIBE_PART_ENV]: '1' } }, windowFor, whoami, 0), false);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(asked, [], 'a Describe part writes nothing');
  // Only the exact mark counts: anything else is an ordinary start.
  assert.equal(announceWindow({ stateDir: '/state', env: { [DESCRIBE_PART_ENV]: 'yes' } }, windowFor, whoami, 0), true);
  assert.equal(announceWindow({ stateDir: '/state', env: {} }, windowFor, whoami, 0), true);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(asked, [
    { stateDir: '/state', caller: WINDOW },
    { stateDir: '/state', caller: WINDOW },
  ]);
});
