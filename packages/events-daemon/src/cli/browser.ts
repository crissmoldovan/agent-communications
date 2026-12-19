import { spawn } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { delimiter, join } from 'node:path';
import { absoluteSearchPath, childEnvironment, windowsSystemProgram } from '@agentcomms/core';

/*
 * Opens Linear's approval page in the person's browser, for `linear connect` at a terminal (design
 * 2026-11-26-linear-app-connect D7). The same opener as the Gmail and Slack packages', kept here rather than imported:
 * best effort, since the address has been printed already; the program named by its full path, never looked up by a
 * bare name (on Windows `rundll32.exe` under the Windows folder, handing the address to `url.dll`'s
 * `FileProtocolHandler`, which no shell stands in front of; `/usr/bin/open` on macOS; elsewhere the `xdg-open` in the
 * first absolute directory of `PATH` that holds one). Only an address on Linear's approval page is opened.
 */

const APPROVAL_PAGE = /^https:\/\/linear\.app\/oauth\/authorize\?[\x21-\x7e]+$/u;

export function openLinearApproval(
  url: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!APPROVAL_PAGE.test(url)) return false;
  const command = opener(platform, env);
  if (command === null) return false;
  // The address is one argument, whole: nothing between here and the handler reads it as anything but an address.
  const args = platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url];
  try {
    const child = spawn(command, args, { stdio: 'ignore', detached: true, env: childEnvironment(env, platform) });
    child.on('error', () => undefined);
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function opener(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string | null {
  if (platform === 'win32') return windowsSystemProgram('rundll32.exe', env);
  if (platform === 'darwin') return '/usr/bin/open';
  for (const directory of absoluteSearchPath((env.PATH ?? '').split(delimiter), platform)) {
    const candidate = join(directory, 'xdg-open');
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Not here: the next directory.
    }
  }
  return null;
}
