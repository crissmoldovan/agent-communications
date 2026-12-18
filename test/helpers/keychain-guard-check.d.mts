/** Throws unless this test run is under the test preload and `load` gives its refusing keyring stand-in. */
export function assertKeychainRefused(load: () => Promise<unknown>): Promise<void>;
