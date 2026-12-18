/**
 * What a message's story means, as a section of the help of the screen it opens in (Messages, Ask about past messages,
 * People). The story has no info button of its own, so each screen shows one, once (the owner, 2026-11-13: say a thing
 * once): what the page is, what it can't say, which stood as a note under it, and that changing who has it applies at
 * once. A module of its own, so the screens that import the story can read this at their own load without a cycle.
 */
import type { PageHelpSection } from '../components/PageHelp.tsx';
import { TAKE_ACTIONS_COPY } from './TakeActions.tsx';

export const STORY_WORDS = {
  helpTitle: 'A message',
  honest: "Built from what Agent Comms saw. Anything an agent did outside Agent Comms isn't here.",
  goneWhy: 'When the event service no longer keeps a message’s details, its page shows what the list read.',
} as const;

export const STORY_HELP_SECTION: PageHelpSection = {
  heading: STORY_WORDS.helpTitle,
  lines: [
    'One message: who it is from, who has it, what happened to it step by step, and the agent sessions that touched it.',
    'Hover who has it, or reach it with the keyboard, for what that means and since when.',
    TAKE_ACTIONS_COPY.appliesAtOnce,
    'See in Activity opens the calls a session made.',
    STORY_WORDS.honest,
    STORY_WORDS.goneWhy,
  ],
};
