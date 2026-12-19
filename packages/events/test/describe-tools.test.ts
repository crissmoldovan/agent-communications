import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DESCRIBE_TOOL_ALLOW_LIST, DESCRIBE_TOOL_SERVER, isDescribeTool } from '../src/index.ts';

// A path, not a URL's pathname: on Windows the pathname is `/D:/…`, which `join` turns into `D:\D:\…`.
const ROOT = fileURLToPath(new URL('../../..', import.meta.url));

/*
 * Describe it's look-ups (0.37.0 round 4, design 2026-10-30-describe-agent §3.2): the one list both locks read — the
 * gateway's `--describe` mode and the CLI's `--allowedTools`. Every name on it is a registered MCP tool, and none of
 * them is one that sends, prepares, drafts, reacts, edits, deletes, downloads, exports, takes, approves, waits, changes
 * anything or calls a judge model.
 */

test('the allow-list is §3.2’s tools, each once, frozen, and every one a registered MCP tool', () => {
  assert.equal(DESCRIBE_TOOL_SERVER, 'agentcomms');
  assert.ok(Object.isFrozen(DESCRIBE_TOOL_ALLOW_LIST));
  assert.equal(new Set(DESCRIBE_TOOL_ALLOW_LIST).size, DESCRIBE_TOOL_ALLOW_LIST.length);
  assert.deepEqual([...DESCRIBE_TOOL_ALLOW_LIST].sort(), [
    'comms_channels_available',
    'comms_orgs_list',
    'events_catalogue_list',
    'events_catalogue_show',
    'events_judge_kinds_list',
    'events_judge_show',
    'events_judges_list',
    'events_rule_check',
    'events_rule_show',
    'events_rule_simplify',
    'events_rule_test',
    'events_rules_list',
    'events_source_show',
    'events_sources_list',
    'events_targets_list',
    'events_workflow_events_list',
    'events_workflow_events_show',
    'gmail_contacts_search',
    'gmail_inbox_show',
    'gmail_inboxes_list',
    'gmail_labels_list',
    'gmail_message_get',
    'gmail_search',
    'gmail_thread_get',
    'slack_channels',
    'slack_people',
    'slack_read',
    'slack_search',
    'slack_thread',
    'slack_workspace_show',
    'slack_workspaces_list',
  ]);
  const capabilities = JSON.parse(readFileSync(join(ROOT, 'capabilities.json'), 'utf8')) as {
    capabilities: { mcp: string | null }[];
  };
  const tools = new Set(capabilities.capabilities.map((row) => row.mcp));
  for (const tool of DESCRIBE_TOOL_ALLOW_LIST) assert.ok(tools.has(tool), `${tool} is a registered MCP tool`);
});

test('nothing on the allow-list writes, sends, approves, waits or calls a model; a prefix is not a tool', () => {
  const never =
    /(?:send|prepare|draft|react|edit|delete|download|export|take|approve|approval|wait|add|remove|update|enable|disable|create|set|purge|retry|drop|pause|resume|stop|judge_test|local_search|whatsapp|resend)/u;
  for (const tool of DESCRIBE_TOOL_ALLOW_LIST) assert.doesNotMatch(tool, never, tool);
  assert.equal(isDescribeTool('slack_search'), true);
  for (const tool of ['slack_', 'slack_search_x', 'slack_post_send', 'events_judge_test', 'gmail_export', ''])
    assert.equal(isDescribeTool(tool), false, tool);
});
