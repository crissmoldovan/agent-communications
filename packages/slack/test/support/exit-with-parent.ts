/**
 * Preloaded into every sign-in listener a test starts: ends the listener once the process that started it has gone, and
 * records where the listener's own stop file is, so its test can ask it to end as the product does.
 *
 * The product must not end a listener with its parent. `--start` exists so that the listener outlives the command that
 * started it — the agent's shell call returns in seconds and the person takes minutes over the consent screen. In a test
 * the parent is the test file's process, and when that dies nobody is ever coming back for the listener.
 *
 * Asked two ways, because each platform answers only one of them. On POSIX an orphan is re-parented, so its parent
 * id changes. Windows never re-parents, so the id stays the same and only asking whether that process still exists
 * tells. Any error from that question counts as gone: `EPERM` means the id now belongs to someone else's process,
 * which is the same answer.
 */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { listenerStopFile } from '../../src/auth/flow.ts';

const parent = process.ppid;

/*
 * The folder a test finds its listeners' stop files in (`stopListeners`): a file named by this listener's pid there
 * holds the path of the stop file the product's listener watches (`listenerStopFile`). A test never signals a listener
 * on the owner's Mac (owner's rule, 2026-11-27): its pid comes from the flow's file, and a pid read from a file is never
 * a signal's target there. So it asks through that stop file, as the product does, and the listener ends itself.
 */
const folder = new URL(import.meta.url).searchParams.get('listeners');
const command = process.argv.indexOf('sign-in-listen');
const flowId = command === -1 ? undefined : process.argv[command + 1];
const stateDir = process.env.AGENT_COMMS_STATE_DIR;
if (folder && flowId && stateDir) {
  try {
    writeFileSync(join(folder, String(process.pid)), listenerStopFile(stateDir, flowId));
  } catch {
    // Not a flow id, or the test's folder has gone: there is nothing for a test to ask through.
  }
}

function parentGone(): boolean {
  if (process.ppid !== parent) return true;
  try {
    process.kill(parent, 0);
    return false;
  } catch {
    return true;
  }
}

const watch = setInterval(() => {
  if (parentGone()) process.exit(0);
}, 100);
// Never the reason a listener stays up: one that has finished its sign-in must still be free to exit.
watch.unref();
