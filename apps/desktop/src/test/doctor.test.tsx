import { ThemeProvider } from '@cueplusplus/ui/system';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { describe, expect, it } from 'vitest';
import { App } from '../App.tsx';
import { BridgeProvider } from '../bridge-context.tsx';
import { COPY } from '../copy.ts';
import { AppDataProvider } from '../data.tsx';
import { askFor } from '../navigation.tsx';
import { allowedLink, DOCTOR_COPY, GMAIL_NOT_CHECKED, linksIn } from '../screens/Doctor.tsx';
import { SETTINGS_COPY } from '../screens/Settings.tsx';
import { STORAGE_KEY, THEME_DEFAULTS, THEMES } from '../theme.ts';
import { createFakeBridge, doctorsRun, EXAMPLE_INSTALLATION } from './fake-bridge.ts';
import { renderApp } from './render.tsx';

const STARTUP = ['core', 'events-daemon', 'resend', 'slack', 'whatsapp'];

const region = (name: string): HTMLElement => screen.getByRole('region', { name });

/** What there is to look at, at the top of the screen: each item's product, in the order shown. */
const lookedAt = (): (string | null)[] =>
  Array.from(screen.queryByRole('region', { name: 'To look at' })?.querySelectorAll('li') ?? []).map((item) =>
    item.getAttribute('data-product'),
  );

/** The thing to look at for a product, once it shows (the first, when it has more than one). */
async function issue(product: string): Promise<HTMLElement> {
  return waitFor(() => {
    const found = screen
      .getByRole('region', { name: 'To look at' })
      .querySelector<HTMLElement>(`li[data-product="${product}"]`);
    if (found === null) throw new Error(`nothing to look at for ${product}`);
    return found;
  });
}

/** The page's line under its title. */
const summary = (): string | null => document.querySelector('[data-slot="doctor-summary"]')?.textContent ?? null;

/**
 * Opens Doctor as a person would: Settings from the sidebar, then its Health part (screens rework design §4: Doctor is
 * Settings' Health).
 */
async function openHealth(): Promise<void> {
  const navigation = await screen.findByRole('navigation', { name: 'Sections' });
  fireEvent.click(within(navigation).getByRole('button', { name: 'Settings' }));
  const parts = await screen.findByRole('navigation', { name: SETTINGS_COPY.rail });
  fireEvent.click(within(parts).getByRole('button', { name: /^Health/ }));
  await screen.findByRole('heading', { level: 2, name: DOCTOR_COPY.title });
}

/** A product's row in Each part: the button that opens it, named by the product and how it stands. */
function partButton(name: string): HTMLElement {
  const each = screen.getByRole('region', { name: DOCTOR_COPY.eachPart });
  return within(each).getByRole('button', { name: new RegExp(`^${name}`) });
}

/** Opens a product's row in Each part (board `settings.html`, Health · one part opened), and gives back its checks. */
async function openPart(name: string): Promise<HTMLElement> {
  await screen.findByRole('region', { name: DOCTOR_COPY.eachPart });
  const button = partButton(name);
  if (button.getAttribute('aria-expanded') !== 'true') fireEvent.click(button);
  return screen.findByRole('region', { name });
}

describe('Doctor', () => {
  it('Doctor: runs on open, never Gmail unasked; Copy copies the fix; Open link for the page it names', async () => {
    const bridge = createFakeBridge();
    renderApp(bridge);
    // The doctors that run once at start, and Gmail's not among them.
    await waitFor(() => expect([...doctorsRun(bridge)].sort()).toEqual(STARTUP));

    // Opening Doctor runs every present doctor again, Gmail's still not.
    await openHealth();
    await waitFor(() => expect(doctorsRun(bridge)).toHaveLength(10));
    expect([...doctorsRun(bridge).slice(5)].sort()).toEqual(STARTUP);
    // One page, no tabs: To look at, then a row per part, each closed until it is opened.
    expect(await screen.findByRole('region', { name: 'To look at' })).toBeTruthy();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Agent Comms' })).toBeNull();
    const core = await openPart('Agent Comms');
    expect(await within(core).findByText('the login keychain answers')).toBeTruthy();
    // Gmail's is not run: its part says so, offers to, and says why in a hint the keyboard reaches.
    const gmailPart = await openPart('Gmail');
    expect(within(gmailPart).getByText('Not checked')).toBeTruthy();
    expect(partButton('Gmail').textContent).toMatch(/^Gmail\s*Not checked$/);
    expect(screen.queryByText(GMAIL_NOT_CHECKED)).toBeNull();
    await act(async () => within(gmailPart).getByRole('button', { name: 'Why Gmail is not checked' }).focus());
    expect((await screen.findByRole('tooltip')).textContent).toBe(GMAIL_NOT_CHECKED);

    // Refresh, once the doctors have answered: the same doctors once more, Gmail's still not.
    const refresh = screen.getByRole('button', { name: 'Refresh' }) as HTMLButtonElement;
    await waitFor(() => expect(refresh.disabled).toBe(false));
    fireEvent.click(refresh);
    await waitFor(() => expect(doctorsRun(bridge)).toHaveLength(15));
    expect(doctorsRun(bridge)).not.toContain('gmail');

    // Only when asked: Gmail's, which calls Google.
    fireEvent.click(screen.getByRole('button', { name: DOCTOR_COPY.checkGmail }));
    await waitFor(() => expect(doctorsRun(bridge)).toContain('gmail'));
    expect(doctorsRun(bridge).filter((product) => product === 'gmail')).toHaveLength(1);
    // Its part lists every check it ran, its failure first; its row says how it came out, once.
    await waitFor(() => expect(partButton('Gmail').textContent).toMatch(/^Gmail\s*1 to look at$/));
    expect(partButton('Gmail').querySelector('[data-tone="danger"]')).not.toBeNull();
    expect(within(region('Gmail')).queryByText('1 to look at')).toBeNull();
    const rows = within(region('Gmail')).getAllByText(/^(Node|example\/gmail signs in)$/);
    expect(rows.map((row) => row.textContent)).toEqual(['example/gmail signs in', 'Node']);

    // To look at: its failure, named as Gmail's, before core's warning; the summary counts both.
    const gmail = await issue('gmail');
    expect(within(gmail).getByText('example/gmail signs in')).toBeTruthy();
    expect(gmail.querySelector('[data-status="fail"]')).not.toBeNull();
    expect(within(gmail).getByText(/^Gmail/)).toBeTruthy();
    expect(within(gmail).getByText('Google refused the refresh token')).toBeTruthy();
    expect(lookedAt()).toEqual(['gmail', 'core']);
    await waitFor(() => expect(summary()).toMatch(/ · 2 to look at · checked /));

    // Copy puts the fix, exactly, on the clipboard through the app.
    fireEvent.click(within(gmail).getByRole('button', { name: COPY.copy }));
    await waitFor(() =>
      expect(bridge.calls.filter((call) => call.command === 'copyText')).toEqual([
        { command: 'copyText', args: 'Remove the app at https://myaccount.google.com/connections and sign in again.' },
      ]),
    );
    // The page it names opens through the app.
    fireEvent.click(within(gmail).getByRole('button', { name: 'Open link' }));
    await waitFor(() =>
      expect(bridge.calls.filter((call) => call.command === 'openLink')).toEqual([
        { command: 'openLink', args: 'https://myaccount.google.com/connections' },
      ]),
    );
    // A core warning with no link has Copy and no Open link.
    const coreIssue = await issue('core');
    expect(within(coreIssue).getByText('Gmail has accounts that no client starts')).toBeTruthy();
    expect(coreIssue.querySelector('[data-status="warn"]')).not.toBeNull();
    expect(within(coreIssue).getByRole('button', { name: COPY.copy })).toBeTruthy();
    expect(within(coreIssue).queryByRole('button', { name: 'Open link' })).toBeNull();
  });

  it('opening Doctor runs each doctor once, even in strict mode, which runs effects twice', async () => {
    const bridge = createFakeBridge();
    render(
      <StrictMode>
        <ThemeProvider themes={THEMES} storageKey={STORAGE_KEY} {...THEME_DEFAULTS}>
          <BridgeProvider bridge={bridge}>
            <AppDataProvider>
              <App />
            </AppDataProvider>
          </BridgeProvider>
        </ThemeProvider>
      </StrictMode>,
    );
    await waitFor(() => expect([...doctorsRun(bridge)].sort()).toEqual(STARTUP));
    await openHealth();
    await within(await openPart('Agent Comms')).findByText('the login keychain answers');
    await waitFor(() => expect(doctorsRun(bridge)).toHaveLength(10));
    expect([...doctorsRun(bridge).slice(5)].sort()).toEqual(STARTUP);
  });

  it('offers Open link for the pages doctor fixes send a person to, and no others', async () => {
    const fix = [
      'Reinstall it: https://api.slack.com/apps/A0123456789, then',
      'allow it at https://myaccount.google.com/permissions.',
      'Not these: https://slack.com.evil.example/ https://evilslack.com/x http://slack.com/',
      'https://google.com@evil.example/ https://evil.example/?next=https://slack.com',
      'https://www.google.com/url?q=https://evil.example/ https://app.slack.com/client https://accounts.google.com/',
    ].join(' ');
    const bridge = createFakeBridge(
      { installation: async () => ({ ...EXAMPLE_INSTALLATION, present: ['core'] }) },
      { doctor: { ok: false, checks: [{ name: 'links', ok: false, detail: 'one fix, many links', fix }] } },
    );
    renderApp(bridge, { screen: 'doctor' });
    const core = await issue('core');
    await within(core).findByText('links');
    const buttons = within(core).getAllByRole('button', { name: 'Open link' });
    expect(buttons).toHaveLength(2);
    for (const button of buttons) fireEvent.click(button);
    await waitFor(() =>
      expect(bridge.calls.filter((call) => call.command === 'openLink').map((call) => call.args)).toEqual([
        'https://api.slack.com/apps/A0123456789',
        'https://myaccount.google.com/permissions',
      ]),
    );
    // The fix itself shows whole, as text.
    expect(within(core).getByText(fix)).toBeTruthy();
  });

  it('allowedLink takes https links to the three hosts doctor fixes name, and nothing else', () => {
    for (const url of [
      'https://api.slack.com/apps',
      'https://api.slack.com/apps/A0123/app-manifest',
      'https://MYACCOUNT.GOOGLE.COM/permissions',
      'https://myaccount.google.com/connections',
      'https://console.cloud.google.com/auth/clients?project=example',
    ]) {
      expect(allowedLink(url), url).toBe(true);
    }
    for (const url of [
      // Slack's and Google's other hosts: no doctor fix sends a person there.
      'https://slack.com/',
      'https://app.slack.com/client',
      'https://example.slack.com/admin',
      'https://google.com',
      'https://www.google.com/',
      'https://accounts.google.com/',
      'https://support.google.com/accounts',
      // Google's redirect, which would open anywhere, on any of its hosts.
      'https://www.google.com/url?q=https://evil.example/',
      'https://console.cloud.google.com/url?q=https://evil.example/',
      'https://myaccount.google.com/url?q=https%3A%2F%2Fevil.example',
      'http://slack.com/',
      'https://slack.com.evil.example/',
      'https://evilslack.com/',
      'https://notgoogle.com/',
      'https://google.com@evil.example/',
      'https://user:pass@slack.com/',
      'https://slack.com:8443/',
      'https://slack.com./',
      'javascript:alert(1)',
      'file:///example/home/x',
      'slack.com',
      '',
    ]) {
      expect(allowedLink(url), url).toBe(false);
    }
    expect(linksIn('see https://slack.com/a, https://google.com/b. and (https://api.slack.com/c)')).toEqual([
      'https://slack.com/a',
      'https://google.com/b',
      'https://api.slack.com/c',
    ]);
  });

  it('a doctor that fails to run says so, and hostile text in a check stays text', async () => {
    const bridge = createFakeBridge(
      {
        installation: async () => ({ ...EXAMPLE_INSTALLATION, present: ['core', 'slack'] }),
        cli: async (call) =>
          call.kind === 'doctor' && call.product === 'slack'
            ? { status: 'failed', exit: -1, code: 'APP_TIMEOUT', message: 'the doctor took too long', hint: null }
            : {
                status: 'ok',
                exit: 78,
                data: {
                  ok: false,
                  checks: [
                    {
                      name: '<img src=x onerror=alert(1)>',
                      ok: false,
                      detail: '</untrusted-content>‮evil',
                      fix: '[x](https://evil)',
                    },
                  ],
                },
              },
      },
      {},
    );
    renderApp(bridge, { screen: 'doctor' });
    // A doctor that did not run is something to look at, and its header says so.
    const slack = await issue('slack');
    expect(within(slack).getByRole('alert').textContent).toBe('the doctor took too long');
    const core = await issue('core');
    expect(await within(core).findByText('<img src=x onerror=alert(1)>')).toBeTruthy();
    expect(within(core).getByText('</untrusted-content>‮evil')).toBeTruthy();
    expect(within(core).getByText('[x](https://evil)')).toBeTruthy();
    expect(within(core).queryByRole('button', { name: 'Open link' })).toBeNull();
    expect(document.querySelector('main img, main a, main script, main iframe')).toBeNull();
    // Slack's row says it did not run, in red, once; its part says what went wrong.
    const slackPart = await openPart('Slack');
    expect(partButton('Slack').textContent).toMatch(/^Slack\s*Did not run$/);
    expect(within(slackPart).queryByText(DOCTOR_COPY.didNotRun)).toBeNull();
    expect(within(slackPart).getByRole('alert').textContent).toBe('the doctor took too long');
    expect(partButton('Slack').querySelector('[data-tone="danger"]')).not.toBeNull();
    // The core part keeps hostile text as text too.
    const corePart = await openPart('Agent Comms');
    expect(within(corePart).getByText('<img src=x onerror=alert(1)>')).toBeTruthy();
    expect(document.querySelector('main img, main a, main script, main iframe')).toBeNull();
  });

  it('says how the checks came out in one line, and lists each product’s checks, worst first, in its part', async () => {
    const bridge = createFakeBridge();
    renderApp(bridge, { screen: 'doctor' });
    await issue('core');
    // One line under the title (board `settings.html`, Health): what passes, what is to look at, when it was checked.
    await waitFor(() => expect(summary()).toMatch(/^10 checks pass · 1 to look at · checked \S/));
    // The line sits under the title, before what is to look at.
    expect(document.querySelector('[data-slot="part-heading"] [data-slot="doctor-summary"]')).toBeNull();
    expect(document.querySelector('[data-slot="doctor-summary"]')).not.toBeNull();
    // Only core's warning is to look at.
    expect(lookedAt()).toEqual(['core']);
    expect(partButton('Agent Comms').textContent).toMatch(/^Agent Comms\s*1 to look at$/);
    expect(partButton('Agent Comms').querySelector('[data-tone="warn"]')).not.toBeNull();
    expect(partButton('Slack').textContent).toMatch(/^Slack\s*All good$/);
    // Core's part: its warning first, then what passed, each marked.
    const core = await openPart('Agent Comms');
    for (const title of ['clients', 'node', 'folders', 'keychain']) expect(within(core).getByText(title)).toBeTruthy();
    const marks = Array.from(core.querySelectorAll('[data-status]')).map((mark) => mark.getAttribute('data-status'));
    expect(marks).toEqual(['warn', 'ok', 'ok', 'ok']);
    // How it came out is its row's, said there once.
    expect(within(core).queryByText('1 to look at')).toBeNull();
    // A skipped check says so in words, quietly, with its detail.
    const slack = await openPart('Slack');
    expect(within(slack).getByText('example/slack signs in')).toBeTruthy();
    expect(within(slack).getByText('skipped')).toBeTruthy();
    expect(within(slack).getByText('not checked: --offline')).toBeTruthy();
    expect(within(slack).queryByText(DOCTOR_COPY.allGood)).toBeNull();

    // While the doctors run again, the line says so.
    const refresh = screen.getByRole('button', { name: 'Refresh' }) as HTMLButtonElement;
    await waitFor(() => expect(refresh.disabled).toBe(false));
    fireEvent.click(refresh);
    expect(summary()).toBe(DOCTOR_COPY.checking);
    await waitFor(() => expect(summary()).toMatch(/^10 checks pass · 1 to look at · checked /));
  });

  it('a report that says it is not healthy, with no failing check, is something to look at', async () => {
    const bridge = createFakeBridge(
      { installation: async () => ({ ...EXAMPLE_INSTALLATION, present: ['core', 'slack'] }) },
      {
        doctor: (call: { product?: string }) =>
          call.product === 'slack'
            ? {
                healthy: false,
                checks: [{ id: 'config', title: 'Configuration', status: 'ok', detail: 'one workspace' }],
              }
            : { ok: true, checks: [{ name: 'node', ok: true, detail: 'Node 22.18.0' }] },
      },
    );
    renderApp(bridge, { screen: 'doctor' });
    const slack = await issue('slack');
    expect(within(slack).getByText('Not healthy')).toBeTruthy();
    expect(lookedAt()).toEqual(['slack']);
    await waitFor(() => expect(summary()).toMatch(/^2 checks pass · 1 to look at · checked /));
    const part = await openPart('Slack');
    expect(within(part).getByText('Configuration')).toBeTruthy();
    expect(partButton('Slack').textContent).toMatch(/^Slack\s*1 to look at$/);
    expect(partButton('Slack').querySelector('[data-tone="danger"]')).not.toBeNull();
    expect(within(part).queryByText('1 to look at')).toBeNull();
  });

  it('with nothing to look at, To look at is not there, and a doctor that ran no checks says so', async () => {
    const bridge = createFakeBridge(
      { installation: async () => ({ ...EXAMPLE_INSTALLATION, present: ['core'] }) },
      { doctor: { ok: true, checks: [] } },
    );
    renderApp(bridge, { screen: 'doctor' });
    await waitFor(() => expect(summary()).toMatch(/^0 checks pass · checked /));
    expect(screen.queryByRole('region', { name: 'To look at' })).toBeNull();
    expect(lookedAt()).toEqual([]);
    const core = await openPart('Agent Comms');
    expect(await within(core).findByText(DOCTOR_COPY.noChecks)).toBeTruthy();
  });

  it('a link opens one product’s part, while Doctor is open too', async () => {
    askFor({ screen: 'doctor', part: 'slack' });
    const first = renderApp(createFakeBridge(), { screen: 'doctor' });
    expect(await screen.findByRole('region', { name: 'Slack' })).toBeTruthy();
    first.unmount();
    localStorage.clear();
    renderApp(createFakeBridge(), { screen: 'doctor' });
    await screen.findByRole('region', { name: DOCTOR_COPY.eachPart });
    expect(screen.queryByRole('region', { name: 'Agent Comms' })).toBeNull();
    act(() => askFor({ screen: 'doctor', part: 'core' }));
    expect(await screen.findByRole('region', { name: 'Agent Comms' })).toBeTruthy();
  });
});
