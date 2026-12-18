// @vitest-environment node
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { prepaintSource } from '../theme.ts';

const APP = fileURLToPath(new URL('../../', import.meta.url));
const read = (path: string): string => readFileSync(`${APP}${path}`, 'utf8');

/**
 * The thirty-eight commands the app's Rust side answers, each granted as `allow-<name>`: Phase C's fourteen, the event
 * service's seven (desktop 0.27.0), `provider_key_set` (0.32.0), which hands an AI provider's key to the CLI on stdin,
 * `app_build` (0.32.0), which build this is, `workflow_positions` and `set_workflow_positions` (0.36.0), where the
 * designer keeps a workflow's boxes, `cli_stream` and `cli_stream_cancel` (0.37.0), Describe it's progress as it
 * works and its Stop, `pick_profile_file` and `open_profile_drop` (0.37.0), a profile's path and never its contents, and
 * `linear_key_call` (0.37.0), which hands a Linear connection's key to the CLI on stdin, `pick_folder` (0.37.0), a
 * folder's path from the same dialog, `project_home_folder` (0.37.0), the folder Agent Comms keeps for a project with
 * none of its own, `ai_sign_in` (0.37.0), Claude's or Codex's sign-in run in the background, and `event_secret` (0.37.0),
 * a subscriber's or target's secret made or set in the app, an address on the CLI's stdin, and `lane_bind`, `laya_setup`,
 * `delivery_resend` and `summary_release` (0.37.0), the person's four other acts in the app, each behind macOS's
 * device-owner prompt, and
 * `channel_secret_call` (0.37.0), a Slack app's client secret or a Resend key on the channel's stdin, `reveal_folder`
 * (0.37.0), a folder a read gave revealed in Finder, and `open_working_folders_link` (0.37.0), Claude Stream's own link to
 * add working folders, built in Rust, and `sessions_on` (0.37.0), Start sessions turned on, behind the same prompt.
 */
const COMMANDS = [
  'installation',
  'cli',
  'open_in_terminal',
  'revoke_preview',
  'copy_text',
  'open_link',
  'open_profile',
  'get_settings',
  'set_folders',
  'set_login_item',
  'updater_state',
  'check_for_updates',
  'install_update',
  'take_deep_link',
  'event_service_state',
  'set_event_service',
  'event_service_retry',
  'restart_event_service',
  'answer_first_start',
  'open_full_disk_access',
  'answer_quit',
  'provider_key_set',
  'linear_key_call',
  'app_build',
  'workflow_positions',
  'set_workflow_positions',
  'cli_stream',
  'cli_stream_cancel',
  'pick_profile_file',
  'open_profile_drop',
  'pick_folder',
  'project_home_folder',
  'ai_sign_in',
  'install_tools',
  'event_secret',
  'lane_bind',
  'laya_setup',
  'delivery_resend',
  'summary_release',
  'channel_secret_call',
  'reveal_folder',
  'open_working_folders_link',
  'sessions_on',
];

/** Phase C's no-egress policy, with the one inline script — the pre-paint script — pinned by its hash (DA7, DA14). */
function expectedPolicy(hash: string): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'sha256-${hash}'`,
    "style-src 'self'",
    "img-src 'self' data:",
    'connect-src ipc: http://ipc.localhost',
    "frame-src 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join('; ');
}

describe('the content policy', () => {
  it("the content policy is phase C's with the pre-paint script pinned by its hash", () => {
    const hash = createHash('sha256').update(prepaintSource(), 'utf8').digest('base64');
    const config = JSON.parse(read('src-tauri/tauri.conf.json'));
    const security = config.app.security;
    expect(security.csp).toBe(expectedPolicy(hash));
    expect(security.devCsp).toBe(
      [
        "default-src 'self'",
        `script-src 'self' 'sha256-${hash}' 'unsafe-inline'`,
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data:",
        'connect-src ipc: http://ipc.localhost ws://localhost:1420',
        "frame-src 'none'",
        "object-src 'none'",
        "form-action 'none'",
        "base-uri 'none'",
      ].join('; '),
    );
    expect(security.dangerousDisableAssetCspModification).toBe(false);
    // Nothing is loaded from anywhere but the app itself: the policy names no host but Tauri's IPC.
    expect(security.csp).not.toMatch(/https?:\/\/(?!ipc\.localhost)/);
  });

  it("the hash pinned is the pre-paint script that opens on cue-ui's soft look (0.34.0), not one before it", () => {
    const source = prepaintSource();
    expect(source).toContain('var T=["soft","cue","terminal"]');
    expect(source).toContain('var k="agent-comms.look.v2"');
    expect(source).toContain('s.style:"soft"');
    const hash = createHash('sha256').update(source, 'utf8').digest('base64');
    const security = JSON.parse(read('src-tauri/tauri.conf.json')).app.security;
    for (const policy of [security.csp, security.devCsp]) {
      const pinned = [...String(policy).matchAll(/'sha256-([^']+)'/g)].map((match) => match[1]);
      expect(pinned).toEqual([hash]);
    }
    // The script 0.27 pinned registered cue and terminal and opened on cue; 0.28 to 0.33's opened on the app's own soft,
    // with no style set or pack, under the key `agent-comms.look`.
    expect(hash).not.toBe('wLkmBKemGb0dgFM5hke0n98F0sY24defqs04ByLzfv8=');
    expect(hash).not.toBe('KJPJ0tKv1rOzFQu+eVuQ/ZCGJAszFoM3ufNE50YXJyQ=');
  });

  it('index.html carries no inline script of its own', () => {
    const html = read('index.html');
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
    expect(scripts).toHaveLength(1);
    const [, attributes = '', body = ''] = scripts[0] ?? [];
    expect(attributes).toMatch(/\btype="module"/);
    expect(attributes).toMatch(/\bsrc="\/src\/main\.tsx"/);
    expect(body.trim()).toBe('');
    expect(html).toMatch(/<title>Agent Comms<\/title>/);
    expect(html).toMatch(/<div id="root"><\/div>/);
    expect(html).not.toMatch(/https?:\/\//);
  });

  it('capabilities grant only events, dragging and the forty commands', () => {
    const capability = JSON.parse(read('src-tauri/capabilities/default.json'));
    expect(capability.windows).toEqual(['main']);
    expect([...capability.permissions].sort()).toEqual(
      [
        'core:event:allow-listen',
        'core:event:allow-unlisten',
        'core:window:allow-start-dragging',
        'core:window:allow-internal-toggle-maximize',
        ...COMMANDS.map((name) => `allow-${name.replaceAll('_', '-')}`),
      ].sort(),
    );
    expect(Object.keys(capability).sort()).toEqual(['$schema', 'description', 'identifier', 'permissions', 'windows']);
  });
});
