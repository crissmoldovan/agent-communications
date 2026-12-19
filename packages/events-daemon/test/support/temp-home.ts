import { join } from 'node:path';
import { openWithFileSecrets } from './stand-ins.ts';

/**
 * Owner options that keep a test's event service out of the person's real home (the second look at 0.33.0, after a
 * test read the person's claude-stream relay token) and out of their real Keychain (2026-11-20, after tests wrote 185
 * master keys there): the owner's home seam is a folder under the test's own temporary one, which holds no relay, so
 * lanes and agent sessions look there; and the owner opens its database with the file secret store chosen, unless the
 * test chose a store itself, so a master key it makes is a file under the test's own state folder. Spread it first, so
 * a test that sets its own home or opens its own database still decides.
 */
export function noRealHome(root: string): {
  readonly homeDirectory: string;
  readonly openDatabase: typeof openWithFileSecrets;
} {
  return { homeDirectory: join(root, 'no-home'), openDatabase: openWithFileSecrets };
}
