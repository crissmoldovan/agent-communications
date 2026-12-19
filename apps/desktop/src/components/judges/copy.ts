import type { LocalModelStatus } from '../../providers.ts';

/*
 * The words of a local model server's status and of the keys on AI accounts (0.32.0), as the owner's prototype of
 * 2026-10-26 gives them (docs/prototypes/2026-10-26-0320: LocalModel, Providers). Where the prototype says something
 * the event service does not do, the words say what it does. Judges' rows and setup dialogs went with the Judges screen:
 * judging is set up in the workspace's AI part (screens rework design 2026-11-16, §4).
 */

export const LOCAL_STATUS_COPY = {
  /** A server that answers with the model on this Mac: a chip, what it found its hover (screen text design, T2). */
  ready: 'Server ready',
  checking: 'Looking for a server at this address…',
  checkAgain: 'Check again',
  unreadable: 'The app could not check this address.',
} as const;

/** `0.35`, for a version the service gave as `0.35.0`. */
function shortVersion(version: string): string {
  return version.replace(/\.0$/u, '');
}

/**
 * What a local model server's status means and what to do, in words (the owner, 2026-11-06: "i see no indication is
 * installed or not"). `row` is the Judges row, for a judge already on; otherwise the dialog, where the person can still
 * turn it on, and is told so. The words say nothing of whether the Mac can run the model: Ollama publishes no figures.
 */
export function localStatusWords(
  status: LocalModelStatus,
  where: 'dialog' | 'row',
): { readonly ok: boolean; readonly says: string; readonly todo: string | null; readonly command: string | null } {
  const needed = shortVersion(status.minimumVersion);
  const blocked =
    where === 'row'
      ? 'A workflow that needs this judge cannot decide until then.'
      : 'You can still turn it on, but a workflow that needs this judge cannot decide until then.';
  switch (status.state) {
    case 'ready':
      return {
        ok: true,
        says: `Ollama ${status.version ?? ''} is running and ${status.model} is on this Mac.`.replace('  ', ' '),
        todo: null,
        command: null,
      };
    case 'nothing-answering':
      return {
        ok: false,
        says:
          where === 'row'
            ? `Nothing is answering at ${status.address}. A workflow that needs this judge cannot decide until it does.`
            : 'Nothing is answering at this address.',
        todo: `Ollama may not be installed, or may not be running. Get it from ollama.com and start it, then check again.${
          where === 'row'
            ? ''
            : ' You can still turn this on, but a workflow that needs this judge cannot decide until something answers.'
        }`,
        command: null,
      };
    case 'too-old':
      return {
        ok: false,
        says: `This is Ollama ${status.version ?? ''}. Decision models need Ollama ${needed} or later.`,
        todo: `Update Ollama from ollama.com, then check again. ${blocked}`,
        command: null,
      };
    case 'model-missing':
      return {
        ok: false,
        says: `Ollama is running, but ${status.model} is not downloaded yet.`,
        todo: `Run this in Terminal, then check again. ${blocked}`,
        command: `ollama pull ${status.model}`,
      };
    case 'model-remote':
      return {
        ok: false,
        says: `Ollama runs ${status.model} somewhere else, not on this Mac, so what a workflow asks it would leave this Mac.`,
        todo:
          where === 'row'
            ? 'Turn it off, or change it to a model that is downloaded to this Mac.'
            : 'It cannot be turned on as a local model. Choose one that is downloaded to this Mac.',
        command: null,
      };
    case 'unrecognised':
      return {
        ok: false,
        says: "Something answers at this address, but it doesn't read as Ollama, so the app can't tell whether the model is there.",
        todo:
          where === 'row'
            ? 'A workflow’s Dry run shows whether it answers.'
            : 'If this is the server you meant, you can still turn it on, and a workflow’s Dry run shows whether it answers.',
        command: null,
      };
  }
}

export const PROVIDERS_COPY = {
  keyAdded: 'Key added',
  noKey: 'No key',
  addKey: 'Add key…',
  replace: 'Replace…',
  saveKey: 'Save key',
  atTerminal: 'Use Terminal…',
  providers: {
    typesafe: {
      name: 'TypeSafe',
      where: 'The makers of Jev. A TypeSafe key reaches Jev directly.',
      getKey: 'Get a key from TypeSafe',
      /** TypeSafe's console, which its quickstart names for keys (read 2026-10-26); `links.rs` opens exactly this. */
      keys: 'https://console.typesafe.ai/keys',
    },
    openrouter: {
      name: 'OpenRouter',
      where: 'One account for many models, Jev among them. OpenRouter bills your OpenRouter account.',
      getKey: 'Get a key from OpenRouter',
      /** OpenRouter's key settings, which its Jev page names (read 2026-10-26); `links.rs` opens exactly this. */
      keys: 'https://openrouter.ai/settings/keys',
    },
    vercel: {
      name: 'Vercel AI Gateway',
      where:
        "One account for many decision models, Jev among them. Vercel bills your Vercel account. Use an AI Gateway API key, from your Vercel dashboard's AI Gateway API Keys page.",
      getKey: null,
      keys: null,
    },
    openai: {
      name: 'OpenAI',
      where: 'The makers of GPT-6 Luna. Use an API key from your OpenAI account.',
      getKey: null,
      keys: null,
    },
    anthropic: {
      name: 'Anthropic',
      where: 'The makers of Claude. With an Anthropic key, Analyse can run on Claude directly (0.33.0).',
      getKey: null,
      keys: null,
    },
  },
  /** A route or a provider whose AI account the workspace shown can't use: as "no key" says the other way it can't run. */
  notEnabledIn: (where: string) => `Not enabled in ${where}`,
  notEnabledAnywhere: 'Not enabled in any workspace',
  removeBodyUsed: (name: string) =>
    `A judge uses your ${name} key. Removing it turns that judge off through ${name}: it answers nothing until you add a key again.`,
} as const;

/** `TypeSafe key`, the field's label. */
export function keyLabel(name: string, replacing: boolean): string {
  return replacing ? `New ${name} key` : `${name} key`;
}

/** `Paste your TypeSafe key`, the field's placeholder. */
export function keyPlaceholder(name: string): string {
  return `Paste your ${name} key`;
}
