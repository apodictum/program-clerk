// What stands above a hook, as `ps` says it. Windows has no such `ps`; Git's says no process there.

import {spawn} from 'node:child_process';
import {once} from 'node:events';
import test from 'tape-six';
import {processAbove, processOf} from '../plugins/program-clerk/scripts/lib/process-above.mjs';

const POSIX = {skip: process.platform === 'win32'};

test("a process's command line is read whole, whatever the terminal's width", POSIX, async t => {
  const long = 'one line\nand another '.repeat(20);
  const waits = () => process.stdin.resume().on('end', () => process.exit());
  const args = ['-e', `(${waits})()`, '--', long, '--the-end'];
  const child = spawn(process.execPath, args, {stdio: ['pipe', 'ignore', 'ignore']});
  try {
    await once(child, 'spawn');
    const [parent, , said] = processOf(child.pid);
    t.equal(parent, process.pid);
    t.ok(said.endsWith('--the-end'), said.slice(-80));
    t.equal(said.match(/and another/g).length, 20);
  } finally {
    child.stdin.end();
    await once(child, 'close');
  }
});

test('the nearest process that fits, and null where none does', t => {
  const table = {40: [30, 'S', 'sh -c x'], 30: [20, 'S+', 'agent --a'], 20: [1, 'Ss', 'agent --b']};
  const above = {pid: 40, processOf: pid => table[pid]};
  t.deepEqual(
    processAbove(args => args.startsWith('agent'), above),
    {
      stat: 'S+',
      args: 'agent --a'
    }
  );
  t.equal(
    processAbove(args => args === 'other', above),
    null
  );
  t.equal(
    processAbove(() => true, {pid: 40, processOf: () => null}),
    null,
    'nothing can tell'
  );
});
