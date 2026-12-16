// Devin moves a command to the background once it printed nothing for ten seconds, and an agent of the
// sweep's has no tool to read it with there. So a script that waits for the server says that it works on.

import {callerOf} from './harness.mjs';

let timer = null;

/** From the first call on, a line each `speaksEvery` milliseconds where the harness needs one. */
export const sayAtWork = (env = process.env) => {
  const {speaksEvery} = callerOf([], env);
  if (!speaksEvery || timer) return;
  timer = setInterval(() => process.stderr.write('[pc] still at work\n'), speaksEvery);
  timer.unref();
};
