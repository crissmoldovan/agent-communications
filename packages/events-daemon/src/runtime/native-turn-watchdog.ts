import { superviseTurn } from './native-turn-supervisor.ts';

/*
 * A native session's watchdog (design 2026-11-21 §7.4): the process the event service starts between itself and one
 * turn of `claude`. What it does is `superviseTurn` (`native-turn-supervisor.ts`), with this process's arguments,
 * environment, folder and fd 3; its group kills go through core's guarded `signalChildGroup`.
 *
 * Usage: `native-turn-watchdog <deadline ms> <grace ms> <program> [flags…]`.
 */

void superviseTurn(process.argv.slice(2), process.env).then((code) => {
  process.exitCode = code;
});
