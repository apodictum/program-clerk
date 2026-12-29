// Loaded into each process of the decoy run: leaves a line for each path in the decoy home that Node's `fs`
// is asked for, since a reader of an agent's files takes a missing one for none and says nothing.

import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {basename, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const {DECOY_HOME, STARTED_LOG} = process.env;
const {appendFileSync} = fs;
Error.stackTraceLimit = 50;

const pathOf = target => {
  if (target instanceof URL) return target.protocol === 'file:' ? fileURLToPath(target) : '';
  return typeof target === 'string' ? target : '';
};

const watched = call =>
  Object.assign(function (target, ...rest) {
    const path = pathOf(target);
    if (path.startsWith(DECOY_HOME + sep)) {
      const by =
        /\btest-[\w-]+\.mjs/.exec(new Error().stack)?.[0] ?? basename(process.argv[1] ?? '');
      appendFileSync(STARTED_LOG, `~${path.slice(DECOY_HOME.length)}, by ${by}\n`);
    }
    return call.call(this, target, ...rest);
  }, call);

for (const holder of [fs, fs.promises])
  for (const [name, call] of Object.entries(holder))
    if (typeof call === 'function' && /^[a-z]/.test(name)) holder[name] = watched(call);
syncBuiltinESMExports();
