import {setTimeout as sleep} from 'node:timers/promises';
import test from 'tape-six';
import {everyPage, gated, pool} from '../plugins/program-clerk/scripts/lib/pool.mjs';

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

test('a gate starts what it is given in turn, a few at a time', async t => {
  const started = [];
  let running = 0;
  let most = 0;
  const answers = await gated(2, run =>
    Promise.all(
      [30, 10, 20, 1, 5].map((ms, i) =>
        run(async () => {
          started.push(i);
          most = Math.max(most, ++running);
          await sleep(ms);
          --running;
          return i;
        })
      )
    )
  );
  t.deepEqual([answers, started, most], [[0, 1, 2, 3, 4], [0, 1, 2, 3, 4], 2]);
});

test('once the work behind a gate has failed, nothing that waits at it starts', async t => {
  const started = [];
  const job = (i, work) => async () => (started.push(i), work());
  const failed = gated(2, run =>
    Promise.all([
      run(
        job(0, async () => {
          throw new Error('first');
        })
      ),
      ...[1, 2, 3].map(i => run(job(i, () => sleep(10))))
    ])
  );
  await t.rejects(failed, /first/);
  const then = [...started];
  await sleep(40);
  t.deepEqual(started, then);
  t.ok(started.length < 4);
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

test('a list read by page comes whole and in order, a few pages at a time, whatever a page holds', async t => {
  const all = Array.from({length: 1234}, (_, i) => i);
  const listOf = held => {
    const seen = {asked: [], atOnce: 0, most: 0};
    seen.pageAt = async (offset, limit) => {
      seen.asked.push([offset, limit]);
      seen.most = Math.max(seen.most, ++seen.atOnce);
      await sleep(1);
      --seen.atOnce;
      return {items: all.slice(offset, offset + Math.min(limit, held)), total: all.length};
    };
    return seen;
  };
  const whole = listOf(100);
  t.deepEqual(await everyPage(whole.pageAt, 100), all);
  t.deepEqual([whole.asked.length, whole.most], [13, 6]);
  t.deepEqual(whole.asked.at(-1), [1200, 34], 'no page past the last');
  t.deepEqual(await everyPage(listOf(37).pageAt, 100), all, 'a server that sends fewer');
  t.deepEqual(await everyPage(listOf(100).pageAt, 100, 250), all.slice(0, 250), 'at most so many');
  t.deepEqual(await everyPage(listOf(100).pageAt, 100, 30), all.slice(0, 30));
  t.deepEqual(await everyPage(async () => ({items: [], total: 0}), 100), []);
  t.deepEqual(await everyPage(async () => ({items: [1, 2]}), 100), [1, 2], 'with no total');
  const shrunk = async offset => ({items: offset < 100 ? all.slice(0, 100) : [], total: 500});
  t.equal((await everyPage(shrunk, 100)).length, 100, 'a list that shrank meanwhile ends');
});
