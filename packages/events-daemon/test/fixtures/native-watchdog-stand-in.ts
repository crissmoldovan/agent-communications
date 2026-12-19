// A stand-in for the native turn's watchdog, for runner tests off a throwaway VM (owner's rule, 2026-11-27): the real
// `superviseTurn`, its arguments, pipes and exit codes, with its two kills replaced. The turn's group is not signalled;
// its program is ended by the handle this process holds on it, its own child (the stand-in `claude` starts nothing
// else). No sweep by marker: nothing is looked up in `ps`, and nothing found there is signalled.
import { superviseTurn } from '../../src/runtime/native-turn-supervisor.ts';

void superviseTurn(process.argv.slice(2), process.env, {
  endGroup: (child, signal) => {
    child.kill(signal);
  },
  endMarked: async () => 0,
}).then((code) => {
  process.exitCode = code;
});
