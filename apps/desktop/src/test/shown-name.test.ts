/*
 * Accounts named by who they are (design 2026-11-10-account-names §3, A2, A3): one row of §3's table each, a name kept
 * for one identity and not another, and an older release that sends none of the new fields. All made up: Mira Lane,
 * Northwind and Larkspur are nobody's.
 */
import { describe, expect, it } from 'vitest';
import {
  type AccountFacts,
  type AccountNameEntry,
  checkedWords,
  labelFor,
  labelProblem,
  passableIdentity,
  readAccountNames,
  resetWords,
  SHOWN_NAME_COPY,
  shownName,
  signedInLines,
} from '../screens/accounts/shown-name.ts';

const NONE: readonly AccountNameEntry[] = [];

/** The shown name, the line under it, and who it is, for one account with no name of the person's. */
const shown = (facts: AccountFacts) => {
  const { name, sub, identity, renamed } = shownName(facts, NONE);
  return { name, sub, identity, renamed };
};

describe('§3: each kind is named by who it is', () => {
  it('Gmail: its email, under it Gmail', () => {
    expect(shown({ kind: 'gmail', id: 'cue/gmail', email: 'mira@northwind.example' })).toEqual({
      name: 'mira@northwind.example',
      sub: 'Gmail',
      identity: 'mira@northwind.example',
      renamed: false,
    });
  });

  it('Slack: the workspace and the person’s Slack name, under it Slack', () => {
    expect(shown({ kind: 'slack', id: 'cue/slack', workspace: 'Northwind', you: 'Mira Lane' })).toEqual({
      name: 'Northwind · as Mira Lane',
      sub: 'Slack',
      identity: 'Northwind · as Mira Lane',
      renamed: false,
    });
  });

  it('Resend: its first verified sending domain, and how many more', () => {
    const one = { kind: 'resend', id: 'cue/resend', domains: ['mail.northwind.example'], keyAccess: 'full' } as const;
    expect(shown(one)).toEqual({
      name: 'mail.northwind.example',
      sub: 'Resend',
      identity: 'mail.northwind.example',
      renamed: false,
    });
    expect(
      shown({ ...one, domains: ['mail.northwind.example', 'news.northwind.example', 'billing.northwind.example'] })
        .name,
    ).toBe('mail.northwind.example +2');
  });

  it('Resend with a sending-only key says so', () => {
    expect(shown({ kind: 'resend', id: 'rgc/resend', domains: null, keyAccess: 'sending' })).toEqual({
      name: 'Resend · sending-only key',
      sub: 'Resend',
      identity: 'Resend · sending-only key',
      renamed: false,
    });
  });

  it('WhatsApp: for Mac or Business', () => {
    expect(shown({ kind: 'whatsapp', id: 'cue/whatsapp', app: 'mac' })).toEqual({
      name: 'WhatsApp for Mac',
      sub: 'WhatsApp',
      identity: 'WhatsApp for Mac',
      renamed: false,
    });
    expect(shown({ kind: 'whatsapp', id: 'rgc/whatsapp', app: 'business' }).name).toBe('WhatsApp Business');
  });

  it('Linear: the email of the key’s owner, under it the Linear workspace', () => {
    expect(
      shown({
        kind: 'linear',
        id: 'lnc_AAAAAAAAAAAAAAAA',
        connectionName: 'Northwind Linear',
        organization: 'Northwind',
        viewer: { email: 'mira@northwind.example', name: 'Mira Lane' },
      }),
    ).toEqual({
      name: 'mira@northwind.example',
      sub: 'Linear workspace Northwind',
      identity: 'mira@northwind.example',
      renamed: false,
    });
  });

  it('Claude: its email, under it Claude Code', () => {
    expect(
      shown({
        kind: 'ai',
        id: 'claude',
        identity: { email: 'mira@northwind.example', organisation: 'Northwind', plan: 'Max' },
      }),
    ).toEqual({
      name: 'mira@northwind.example',
      sub: 'Claude Code',
      identity: 'mira@northwind.example',
      renamed: false,
    });
  });

  it('Codex: how it is signed in, as it names no account', () => {
    expect(shown({ kind: 'ai', id: 'codex', identity: { via: 'chatgpt' } })).toEqual({
      name: 'Codex · ChatGPT account',
      sub: 'Codex',
      identity: 'Codex · ChatGPT account',
      renamed: false,
    });
    expect(shown({ kind: 'ai', id: 'codex', identity: { via: 'api-key' } }).name).toBe('Codex · API key');
  });

  it('an API key: its provider’s name, under it what it bills, and no identity', () => {
    expect(shown({ kind: 'ai', id: 'openrouter', identity: null })).toEqual({
      name: 'OpenRouter',
      sub: 'One account for many models',
      identity: null,
      renamed: false,
    });
    expect(shown({ kind: 'ai', id: 'anthropic', identity: null })).toEqual({
      name: 'Anthropic',
      sub: 'Bills your Anthropic account',
      identity: null,
      renamed: false,
    });
  });

  it('Ollama: on this Mac', () => {
    expect(shown({ kind: 'ai', id: 'ollama', identity: null })).toEqual({
      name: 'Ollama on this Mac',
      sub: 'Runs here',
      identity: null,
      renamed: false,
    });
  });
});

describe('an older release, which sends none of the new fields', () => {
  it('names each by what it can: its workspace, its connection, its name for agents', () => {
    expect(shown({ kind: 'slack', id: 'cue/slack', workspace: 'Northwind', you: null })).toEqual({
      name: 'Northwind',
      sub: 'Slack',
      identity: null,
      renamed: false,
    });
    expect(shown({ kind: 'slack', id: 'cue/slack', workspace: null, you: null }).name).toBe('cue/slack');
    expect(shown({ kind: 'resend', id: 'cue/resend', domains: null, keyAccess: null }).name).toBe('cue/resend');
    expect(shown({ kind: 'whatsapp', id: 'cue/whatsapp', app: null }).name).toBe('cue/whatsapp');
    expect(
      shown({
        kind: 'linear',
        id: 'lnc_AAAAAAAAAAAAAAAA',
        connectionName: 'Northwind Linear',
        organization: 'Northwind',
        viewer: null,
      }).name,
    ).toBe('Northwind Linear');
    expect(shown({ kind: 'ai', id: 'claude', identity: null }).name).toBe('Claude on this Mac');
    expect(shown({ kind: 'ai', id: 'codex', identity: null }).name).toBe('Codex on this Mac');
  });
});

describe('A2, A3: a name the person gave', () => {
  const billing: AccountNameEntry = {
    kind: 'gmail',
    id: 'rgc/gmail',
    label: 'Larkspur billing',
    identity: 'billing@larkspur.example',
  };

  it('shows their name, with who it is under it, while it is that identity', () => {
    const named = shownName({ kind: 'gmail', id: 'rgc/gmail', email: 'billing@larkspur.example' }, [billing]);
    expect(named).toMatchObject({
      name: 'Larkspur billing',
      sub: 'billing@larkspur.example',
      renamed: true,
      defaultName: 'billing@larkspur.example',
    });
    expect(resetWords(named)).toBe(SHOWN_NAME_COPY.resetEmail);
  });

  it('is not inherited by another identity under the same name for agents', () => {
    const other = shownName({ kind: 'gmail', id: 'rgc/gmail', email: 'studio@larkspur.example' }, [billing]);
    expect(other).toMatchObject({ name: 'studio@larkspur.example', sub: 'Gmail', renamed: false });
    // Nor by an account whose identity can't be read.
    expect(labelFor([billing], 'gmail', 'rgc/gmail', null)).toBeNull();
    // Nor by an account of another kind or name.
    expect(labelFor([billing], 'slack', 'rgc/gmail', 'billing@larkspur.example')).toBeNull();
    expect(labelFor([billing], 'gmail', 'cue/gmail', 'billing@larkspur.example')).toBeNull();
  });

  it('a key’s name is kept by its id, and goes back to the default name', () => {
    const named = shownName({ kind: 'ai', id: 'openrouter', identity: null }, [
      { kind: 'ai', id: 'openrouter', label: 'OpenRouter — team key', identity: null },
    ]);
    expect(named).toMatchObject({ name: 'OpenRouter — team key', sub: 'OpenRouter', renamed: true });
    expect(resetWords(named)).toBe(SHOWN_NAME_COPY.resetDefault);
  });

  it('a renamed Linear connection says who it is and where', () => {
    const named = shownName(
      {
        kind: 'linear',
        id: 'lnc_AAAAAAAAAAAAAAAA',
        connectionName: 'Northwind Linear',
        organization: 'Northwind',
        viewer: { email: 'mira@northwind.example', name: 'Mira Lane' },
      },
      [{ kind: 'linear', id: 'lnc_AAAAAAAAAAAAAAAA', label: 'Issues', identity: 'mira@northwind.example' }],
    );
    expect(named).toMatchObject({ name: 'Issues', sub: 'mira@northwind.example · Linear workspace Northwind' });
  });

  it('a name kept with no identity applies whoever it is, as one given before identities were known', () => {
    const named = shownName({ kind: 'slack', id: 'cue/slack', workspace: 'Northwind', you: 'Mira Lane' }, [
      { kind: 'slack', id: 'cue/slack', label: 'Northwind chat', identity: null },
    ]);
    expect(named.name).toBe('Northwind chat');
  });
});

describe('core’s list, read', () => {
  it('keeps what it can read and passes over the rest', () => {
    expect(
      readAccountNames({
        names: [
          { kind: 'gmail', id: 'rgc/gmail', label: 'Larkspur billing', identity: 'billing@larkspur.example' },
          { kind: 'ai', id: 'openrouter', label: 'Team key' },
          { kind: 'teams', id: 'x', label: 'y' },
          { kind: 'gmail', id: 'cue/gmail', label: '   ' },
          { kind: 'gmail', id: 7, label: 'z' },
          'nothing',
        ],
      }),
    ).toEqual([
      { kind: 'gmail', id: 'rgc/gmail', label: 'Larkspur billing', identity: 'billing@larkspur.example' },
      { kind: 'ai', id: 'openrouter', label: 'Team key', identity: null },
    ]);
    expect(readAccountNames({ nothing: [] })).toBeNull();
    expect(readAccountNames([])).toBeNull();
  });
});

describe('the details', () => {
  it('say who each is signed in as, and how, from what was read', () => {
    expect(signedInLines({ kind: 'slack', id: 'cue/slack', workspace: 'Northwind', you: 'Mira Lane' })).toEqual([
      { term: 'Signed in as', value: 'Mira Lane, in the Northwind Slack' },
    ]);
    expect(
      signedInLines({ kind: 'resend', id: 'cue/resend', domains: ['mail.northwind.example'], keyAccess: 'full' }),
    ).toEqual([{ term: 'Signed in as', value: 'A key for the sending domain mail.northwind.example' }]);
    expect(signedInLines({ kind: 'resend', id: 'rgc/resend', domains: null, keyAccess: 'sending' })).toEqual([
      { term: 'Signed in as', value: SHOWN_NAME_COPY.sendingOnlyKey },
    ]);
    expect(signedInLines({ kind: 'whatsapp', id: 'cue/whatsapp', app: 'mac' })).toEqual([
      { term: 'Signed in as', value: 'WhatsApp for Mac. Its own number isn’t known.' },
    ]);
    expect(
      signedInLines({
        kind: 'ai',
        id: 'claude',
        identity: { email: 'mira@northwind.example', organisation: 'Northwind', plan: 'Max' },
      }),
    ).toEqual([
      { term: 'Signed in as', value: 'mira@northwind.example' },
      { term: 'Organisation', value: 'Northwind' },
      { term: 'Plan', value: 'Max' },
      { term: 'Sign-in', value: 'Claude Code’s own, on this Mac' },
    ]);
    expect(signedInLines({ kind: 'ai', id: 'codex', identity: { via: 'chatgpt' } })).toEqual([
      { term: 'Signed in as', value: 'A ChatGPT account. Codex doesn’t say which.' },
      { term: 'Sign-in', value: 'Codex’s own, on this Mac' },
    ]);
    expect(signedInLines({ kind: 'ai', id: 'openrouter', identity: null })).toEqual([
      { term: 'Signed in as', value: 'An OpenRouter key. A key doesn’t say whose account it is.' },
    ]);
    expect(signedInLines({ kind: 'ai', id: 'vercel', identity: null })[0]?.value).toBe(
      'A Vercel AI Gateway key. A key doesn’t say whose account it is.',
    );
    // What wasn't read isn't said.
    expect(signedInLines({ kind: 'whatsapp', id: 'cue/whatsapp', app: null })).toEqual([]);
  });

  it('say when it was checked in the person’s words', () => {
    const now = new Date(2026, 10, 10, 12, 0);
    expect(checkedWords(new Date(2026, 10, 10, 9, 14), now)).toMatch(/^Today at /u);
    expect(checkedWords(new Date(2026, 10, 9, 18, 40), now)).toMatch(/^Yesterday at /u);
    expect(checkedWords(new Date(2026, 10, 1, 9, 0), now)).not.toMatch(/^(Today|Yesterday)/u);
  });
});

describe('a name core keeps', () => {
  it('is 1 to 60 characters, starts with no dash, and holds no hidden character', () => {
    expect(labelProblem('Larkspur billing')).toBeNull();
    expect(labelProblem('  Larkspur billing  ')).toBeNull();
    expect(labelProblem('é'.repeat(60))).toBeNull();
    expect(labelProblem('')).toBe(SHOWN_NAME_COPY.giveName);
    expect(labelProblem('   ')).toBe(SHOWN_NAME_COPY.giveName);
    expect(labelProblem('é'.repeat(61))).toBe(SHOWN_NAME_COPY.tooLong);
    expect(labelProblem('--reset')).toBe(SHOWN_NAME_COPY.noDash);
    for (const hidden of ['a\nb', 'a\tb', 'a‮b', 'a​b', 'a⁦b', 'a\u0007b']) {
      expect(labelProblem(hidden)).toBe(SHOWN_NAME_COPY.noHidden);
    }
  });

  it('is kept with an identity only when Rust can pass it on', () => {
    expect(passableIdentity('mira@northwind.example')).toBe('mira@northwind.example');
    expect(passableIdentity('Northwind · as Mira Lane')).toBe('Northwind · as Mira Lane');
    expect(passableIdentity(null)).toBeNull();
    expect(passableIdentity('-x')).toBeNull();
    expect(passableIdentity('North‮wind · as Mira')).toBeNull();
    expect(passableIdentity(' padded')).toBeNull();
  });
});
