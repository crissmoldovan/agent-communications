/**
 * The hidden command every CLI that asks the registry answers to — `agentcomms`, `agent-gmail`, `agent-slack`,
 * `agent-resend` — with the claim's time after it: the ask a command handed on (`terminalUpdateHooks`). Not in any
 * help, never given the update notice, and nothing a person or an agent runs.
 *
 * In a module of its own, and re-exported from `update-check.ts`: core's CLI compares every command with it before it
 * runs one, and loads the update check only for a command that needs it.
 */
export const UPDATE_CHECK_CHILD_COMMAND = 'update-check-child';
