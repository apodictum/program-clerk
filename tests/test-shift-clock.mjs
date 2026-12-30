import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import test from 'tape-six';
import {removeAll, scratch} from './helpers.mjs';

const DAY_MS = 864e5;
const SHIM = new URL('shift-clock.mjs', import.meta.url).href;
const {NODE_OPTIONS, CLOCK_DAYS = '0', ...REAL} = process.env;

const inNode = (code, env) =>
  JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], {env}));
const near = (time, wanted) => Math.abs(time - wanted) < 60_000;

// A number that `console.log` prints takes a color where the tester's settings ask for one.
const NOW = 'process.stdout.write(String(Date.now()))';

const readClocks = async (file, NOW) => {
  const {execFileSync} = await import('node:child_process');
  const {statSync, utimesSync, writeFileSync} = await import('node:fs');
  const at = () => statSync(file).mtimeMs;
  writeFileSync(file, '');
  const seen = {
    now: Date.now(),
    made: new Date().getTime(),
    parsed: Date.parse(Date()),
    wrote: at()
  };
  const week = Date.now() - 7 * 864e5;
  utimesSync(file, new Date(week), new Date(week));
  seen.byDate = at() - week;
  utimesSync(file, week / 1000, week / 1000);
  seen.byNumber = at() - week;
  seen.child = Number(execFileSync(process.execPath, ['-e', NOW]));
  seen.fixed = new Date(0).toISOString();
  seen.isDate = statSync(file).mtime instanceof Date && new Date() instanceof Date;
  console.log(JSON.stringify(seen));
};

test('the shim moves Date, the times of files, and the clock of a Node child', t => {
  const dir = scratch();
  try {
    const code = `await (${readClocks})(${JSON.stringify(join(dir, 'file'))}, ${JSON.stringify(NOW)});`;
    const seen = inNode(code, {...REAL, CLOCK_DAYS: '400', NODE_OPTIONS: `--import=${SHIM}`});
    const real = inNode(NOW, REAL);
    for (const name of ['now', 'made', 'parsed', 'wrote', 'child'])
      t.ok(near(seen[name], real + 400 * DAY_MS), name);
    t.ok(near(seen.byDate, 0), 'a time set by a Date reads as set');
    t.ok(near(seen.byNumber, 0), 'and by a number of seconds');
    t.equal(seen.fixed, '1970-01-01T00:00:00.000Z', 'a time that is given stays');
    t.ok(seen.isDate, 'each is a Date');
  } finally {
    removeAll(dir);
  }
});

test('this process has the clock its run asked for', t => {
  t.ok(near(Date.now(), inNode(NOW, REAL) + CLOCK_DAYS * DAY_MS));
});
