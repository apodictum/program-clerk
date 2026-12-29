import {setTimeout as sleep} from 'node:timers/promises';
import test from 'tape-six';
import {pool} from '../plugins/program-clerk/scripts/lib/pool.mjs';

test('the jobs run a few at a time, and answer in their own order', async t => {
  let running = 0;
  let most = 0;
  const jobs = [30, 10, 20, 1, 5].map((ms, i) => async () => {
    most = Math.max(most, ++running);
    await sleep(ms);
    --running;
    return i;
  });
  t.deepEqual(await pool(jobs, 2), [0, 1, 2, 3, 4]);
  t.equal(most, 2);
  t.deepEqual(await pool([]), []);
});

test('once a job has failed, no other starts', async t => {
  const started = [];
  let finish;
  const last = new Promise(resolve => (finish = resolve));
  const jobs = [
    async () => {
      throw new Error('first');
    },
    () => last,
    ...Array(10).fill(async () => {})
  ].map((job, i) => () => (started.push(i), job()));
  await t.rejects(pool(jobs, 2), /first/);
  finish();
  await sleep(10);
  t.deepEqual(started, [0, 1], 'not even after one that was running ends');
});
