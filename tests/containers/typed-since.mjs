// What a script of the plugin's finds in the session of the agent whose shell runs it: the person's latest
// message there since the time given, from which `/pc reflect` takes what they picked.

import {sessionOf} from '../../plugins/program-clerk/scripts/lib/common.mjs';
import {topOf} from '../../plugins/program-clerk/scripts/lib/checkout.mjs';
import {callerOf} from '../../plugins/program-clerk/scripts/lib/harness.mjs';
import {readerOf} from '../../plugins/program-clerk/scripts/lib/sessions/index.mjs';
import {lastTypedSince} from '../../plugins/program-clerk/scripts/lib/turns.mjs';

const {env} = process;
const tops = [topOf(process.cwd()), process.cwd()];
const reader = readerOf(callerOf([], env), env);
console.log(
  `typed since: [${lastTypedSince(process.argv[2], {reader, tops, current: sessionOf(env), env})}]`
);
