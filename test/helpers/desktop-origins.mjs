/*
 * A process started by one app or another, for the tests of what each app may do (`desktop-origin-callers.mjs`): core's
 * own `desktopAppOrigin`, with a stand-in for `ps` and `codesign` that says which signed app the parent is. The check
 * itself is the real one, so a caller that names the wrong thing, or nothing, is answered as it would be on a Mac. No
 * real app, process or signature is read.
 */

/** The two apps, as `codesign` tells them apart: the identifier their signature carries. */
const SIGNED_AS = {
  'agent-comms': 'com.cueplusplus.agentcomms',
  'session-board': 'com.crissmoldovan.session-board',
};

/** What a run that may go on is stopped with, so a test asks who may and never does the act itself. */
export const MAY = 'this app may: stopped here by the test, before anything was done';

/**
 * An origin check as a CLI's test hands it in, for a command `app` started. `stop`: once the app is taken, throw `stop()`
 * instead of going on.
 */
export function startedBy(app, desktopAppOrigin, stop) {
  const exec = async (file, args) => {
    if (file === '/bin/ps') return `/Applications/${app}.app/Contents/MacOS/${app}\n`;
    if (file !== '/usr/bin/codesign') throw new Error(`no stand-in for ${file}`);
    const requirement = String(args[args.indexOf('--test-requirement') + 1]);
    if (requirement.includes(`identifier "${SIGNED_AS[app]}"`)) return '';
    throw new Error('codesign: code failed to satisfy specified code requirement(s)');
  };
  return async (question) => {
    const origin = await desktopAppOrigin({ ...question, ppid: 4242, platform: 'darwin', exec });
    if (origin.ok && stop !== undefined) throw stop();
    return origin;
  };
}
