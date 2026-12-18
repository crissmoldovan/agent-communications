/**
 * Describe it's look-ups (0.37.0 round 4, design 2026-10-30-describe-agent §3.1, §3.2, §4): the one list of tools the
 * agent may call while it drafts a workflow, all of them reads. Pure data, so the two locks on it read the very same
 * words: the `agentcomms` gateway's `--describe` mode exposes only these tools (core), and the CLI passes each to the
 * person's `claude` as `--allowedTools mcp__agentcomms__<tool>`, every other refused without asking (events-daemon).
 *
 * Nothing that sends, prepares, drafts, reacts, edits, deletes, downloads, exports, takes, approves, waits on an
 * approval or changes anything is here, nor `events_judge_test`, which calls a judge model; nor local search (S13),
 * WhatsApp or Resend, which this release leaves out (§3.2, §7).
 */

/** The one MCP server a Describe it turn has: the person's own `agentcomms` gateway, in `--describe` mode (§3.1). */
export const DESCRIBE_TOOL_SERVER = 'agentcomms';

/** Every tool the agent may call (§3.2), by the name the gateway gives it. */
export const DESCRIBE_TOOL_ALLOW_LIST: readonly string[] = Object.freeze([
  // Slack: which workspace, which channel or conversation, which person, and what was said.
  'slack_workspaces_list',
  'slack_workspace_show',
  'slack_channels',
  'slack_people',
  'slack_search',
  'slack_read',
  'slack_thread',
  // Gmail: which inbox, which label, which person, and what was written.
  'gmail_inboxes_list',
  'gmail_inbox_show',
  'gmail_labels_list',
  'gmail_contacts_search',
  'gmail_search',
  'gmail_message_get',
  'gmail_thread_get',
  // Workflows: the catalogue, the sources, the person's workflows, targets and judges, and the reads that check a draft.
  'events_catalogue_list',
  'events_catalogue_show',
  'events_sources_list',
  'events_source_show',
  'events_rules_list',
  'events_rule_show',
  'events_targets_list',
  'events_judges_list',
  'events_judge_show',
  'events_judge_kinds_list',
  'events_workflow_events_list',
  'events_workflow_events_show',
  'events_rule_check',
  'events_rule_test',
  'events_rule_simplify',
  // This Mac: which channels are set up, and the organisations.
  'comms_channels_available',
  'comms_orgs_list',
]);

/** Whether `tool` is one the agent may call (§3.2): an own entry of the list, never a prefix or a pattern of one. */
export function isDescribeTool(tool: string): boolean {
  return DESCRIBE_TOOL_ALLOW_LIST.includes(tool);
}
