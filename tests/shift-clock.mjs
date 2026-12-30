// Loaded into each Node process of the run under a moved clock: `Date` is CLOCK_DAYS days ahead, and so is
// each file's time that `fs` reads, while one that it sets goes back by as much. A program that is not Node,
// such as git, keeps the real clock, and so do the calls of `fs` that take a callback or give a promise.

import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';

const AHEAD_MS = Number(process.env.CLOCK_DAYS) * 864e5;
const RealDate = Date;
const realNow = RealDate.now;

RealDate.now = () => realNow() + AHEAD_MS;
globalThis.Date = new Proxy(RealDate, {
  construct: (target, args, called) =>
    Reflect.construct(target, args.length ? args : [target.now()], called),
  apply: target => new target(target.now()).toString()
});

for (const name of ['statSync', 'lstatSync', 'fstatSync']) {
  const real = fs[name];
  fs[name] = (...args) => {
    const stats = real(...args);
    if (stats)
      for (const time of ['atimeMs', 'mtimeMs', 'ctimeMs', 'birthtimeMs']) stats[time] += AHEAD_MS;
    return stats;
  };
}

const realTime = time =>
  typeof time === 'number' ? time - AHEAD_MS / 1000 : new RealDate(Number(time) - AHEAD_MS);
for (const name of ['utimesSync', 'lutimesSync', 'futimesSync']) {
  const real = fs[name];
  fs[name] = (file, ...times) => real(file, ...times.map(realTime));
}
syncBuiltinESMExports();
