/**
 * A version the event service refuses at approval for a native session's reason (design 2026-11-21 §7.10, §8, §9.2,
 * board `native-sessions.html` `#approve-refused`): the review shows it in place of Approve, with its fix. The refusal
 * comes back as `BAD_DATA` with its reason only in details the app's envelope does not carry, so it is known here by its
 * message: `<step>: <words>`, which `nativeSessionApprovalCheck` writes from a closed table of words
 * (`runtime/workflow/native-session-approval.ts`), or, for the folders and instruction files the approval also checks,
 * the event service's own sentence (`NATIVE_REFUSAL_SERVICE_PATTERNS`). Any other message is not one of these, and is
 * shown as written.
 */

/** The approval-time reasons of §7.10 a version may be refused for, by the service's words for each. */
export type NativeRefusalWordsReason =
  | 'PROVIDER_NOT_OFFERED'
  | 'ACCEPT_EDITS_OUTSIDE_RUN_WORKTREE'
  | 'NO_CHECKOUT'
  | 'CONTEXT_STEP_FIELD'
  | 'SESSION_TEXT_AT_PATH'
  | 'SESSIONS_OFF'
  | 'AI_ACCOUNT_NOT_ENABLED'
  | 'PROGRAM_UNAVAILABLE'
  | 'PROGRAM_VERSION_NOT_CHECKED'
  /** `PROGRAM_UNAVAILABLE` when Claude Code is on this Mac, but not where it may be trusted: its own words (§9.4). */
  | 'PROGRAM_UNTRUSTED';

/** The ones known by a sentence that names a folder or a project: a session target's folder, an instruction file. */
export type NativeRefusalPatternReason =
  | 'SESSION_FOLDER_HOME'
  | 'AGENT_COMMS_FOLDER'
  | 'OUTSIDE_ALLOWED_ROOTS'
  | 'INSTRUCTIONS_LINK';

export type NativeRefusalReason = NativeRefusalWordsReason | NativeRefusalPatternReason;

/** The event service's words for each, as its refusal's message ends: held to its table by a lockstep test. */
export const NATIVE_REFUSAL_SERVICE_WORDS: Readonly<Record<NativeRefusalWordsReason, string>> = {
  PROVIDER_NOT_OFFERED: 'Codex is not offered for sessions yet',
  ACCEPT_EDITS_OUTSIDE_RUN_WORKTREE: 'Edit files needs a worktree this run makes',
  NO_CHECKOUT: 'a session works in a fresh worktree of a project’s checkout, and there is none here',
  CONTEXT_STEP_FIELD: 'a step output with no pattern Agent Comms passes on',
  SESSION_TEXT_AT_PATH: 'the session’s own words hold an @ before a name, which Claude Code reads as a file to attach',
  SESSIONS_OFF: 'Start sessions is off',
  AI_ACCOUNT_NOT_ENABLED: 'Claude is not enabled for this workspace',
  PROGRAM_UNAVAILABLE: 'Claude Code is not on this Mac where it may be trusted',
  PROGRAM_VERSION_NOT_CHECKED: 'this version of Claude Code has not been checked for sessions',
  PROGRAM_UNTRUSTED: 'Claude Code is on this Mac, but not where Agent Comms may trust it',
};

/**
 * The event service's sentences for the folder and instruction-file refusals the approval can show (§7.10): a session
 * target's folder (`agent-sessions.ts`'s activation check) and an instruction file that is a link (`INSTRUCTIONS_LINK`,
 * read when the version is prepared). Each names a folder or a project, so it is known by its shape, held to the event
 * service's source by a lockstep test.
 */
export const NATIVE_REFUSAL_SERVICE_PATTERNS: Readonly<Record<NativeRefusalPatternReason, RegExp>> = {
  SESSION_FOLDER_HOME:
    /^the session folder .+ is your home folder itself, which no session is started in or sent to$/su,
  AGENT_COMMS_FOLDER:
    /^the session folder .+ is, or holds, a folder no session works in: Agent Comms' own, your Downloads, Claude's or Codex's, or the relay's home$/su,
  OUTSIDE_ALLOWED_ROOTS:
    /^the session folder .+ (?:is not inside the relay's allowed roots|cannot be checked: the relay does not say its allowed roots, and none is set: .+)$/su,
  INSTRUCTIONS_LINK: /^(?<at>[^:\n]+): an instruction file in .+ is a link, or is reached through one$/su,
};

/** Where a refusal is fixed: Settings › Integrations › Agent sessions, AI accounts, or the draft itself. */
export type NativeRefusalFix = 'agent-sessions' | 'ai-accounts' | 'edit';

export const NATIVE_REFUSAL_FIXES: Readonly<Record<NativeRefusalReason, NativeRefusalFix>> = {
  PROVIDER_NOT_OFFERED: 'edit',
  ACCEPT_EDITS_OUTSIDE_RUN_WORKTREE: 'edit',
  NO_CHECKOUT: 'edit',
  CONTEXT_STEP_FIELD: 'edit',
  SESSION_TEXT_AT_PATH: 'edit',
  SESSIONS_OFF: 'agent-sessions',
  AI_ACCOUNT_NOT_ENABLED: 'ai-accounts',
  PROGRAM_UNAVAILABLE: 'agent-sessions',
  PROGRAM_VERSION_NOT_CHECKED: 'agent-sessions',
  PROGRAM_UNTRUSTED: 'agent-sessions',
  // Allow the folder in Agent sessions; the others are the draft's to change.
  OUTSIDE_ALLOWED_ROOTS: 'agent-sessions',
  SESSION_FOLDER_HOME: 'edit',
  AGENT_COMMS_FOLDER: 'edit',
  INSTRUCTIONS_LINK: 'edit',
};

/** The review's words: the refusal, short, and the button that fixes it (screen text T6: an error that stops you). */
export const NATIVE_REFUSAL_COPY = {
  titles: {
    PROVIDER_NOT_OFFERED: 'Codex isn’t offered for sessions yet',
    ACCEPT_EDITS_OUTSIDE_RUN_WORKTREE: 'Edit files needs a worktree this run makes',
    NO_CHECKOUT: 'A session needs a project’s checkout to work in',
    CONTEXT_STEP_FIELD: 'It gives the session a step’s output Agent Comms doesn’t pass on',
    SESSION_TEXT_AT_PATH: 'Its words to the session have an @ before a name',
    SESSIONS_OFF: 'Start sessions is off',
    AI_ACCOUNT_NOT_ENABLED: 'Claude isn’t enabled in this workspace',
    PROGRAM_UNAVAILABLE: 'Claude Code isn’t on this Mac',
    PROGRAM_VERSION_NOT_CHECKED: 'This version of Claude Code isn’t checked for sessions yet',
    PROGRAM_UNTRUSTED: 'Claude Code isn’t in a safe folder',
    OUTSIDE_ALLOWED_ROOTS: 'Its folder isn’t one a session may work in',
    SESSION_FOLDER_HOME: 'A session can’t work in your home folder',
    AGENT_COMMS_FOLDER: 'A session can’t work in that folder',
    INSTRUCTIONS_LINK: 'An instruction file in the project is a link',
  } satisfies Readonly<Record<NativeRefusalReason, string>>,
  /** What some mean, behind the refusal's ⓘ (screen text T3): only where the title alone doesn't say what to do. */
  details: {
    PROGRAM_UNTRUSTED:
      'Claude Code is on this Mac, but in a folder that others can change, or one a session works in, so Agent Comms won’t run it from there. Install it where only you can change it.',
    AGENT_COMMS_FOLDER:
      'It is, or holds, a folder no session works in: Agent Comms’ own, your Downloads, or Claude’s or Codex’s.',
    INSTRUCTIONS_LINK:
      'Agent Comms reads only instruction files that are files in the project. Commit the file itself in place of the link, then review it again.',
    SESSION_TEXT_AT_PATH:
      'Claude Code attaches the file an @ names. Write it without the @, or with a space after it, then review it again.',
  } as Partial<Readonly<Record<NativeRefusalReason, string>>>,
  why: 'Why',
  fixes: {
    'agent-sessions': 'Agent sessions ›',
    'ai-accounts': 'AI accounts ›',
    edit: 'Back to editing',
  } satisfies Readonly<Record<NativeRefusalFix, string>>,
} as const;

/** A refusal read from its message: its reason, and the step, target or workflow its message names first. */
export interface NativeRefusal {
  readonly reason: NativeRefusalReason;
  readonly at: string;
}

/** The native-session refusal a message says, or null for any other message. */
export function nativeRefusalOf(message: string): NativeRefusal | null {
  const text = message.trim();
  for (const [reason, words] of Object.entries(NATIVE_REFUSAL_SERVICE_WORDS) as [NativeRefusalWordsReason, string][]) {
    const tail = `: ${words}`;
    if (text.endsWith(tail) && text.length > tail.length) return { reason, at: text.slice(0, -tail.length) };
  }
  for (const [reason, pattern] of Object.entries(NATIVE_REFUSAL_SERVICE_PATTERNS) as [
    NativeRefusalPatternReason,
    RegExp,
  ][]) {
    const found = pattern.exec(text);
    if (found !== null) return { reason, at: found.groups?.at ?? '' };
  }
  return null;
}
