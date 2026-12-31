/**
 * Runs the `jobs`, functions that answer promises, at most `width` at a time; answers in order. Once one
 * has failed, no other starts.
 */
export const pool = async (jobs, width = 6) => {
  const results = new Array(jobs.length);
  let next = 0;
  const work = async () => {
    while (next < jobs.length) {
      const i = next++;
      try {
        results[i] = await jobs[i]();
      } catch (error) {
        next = jobs.length;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({length: Math.min(width, jobs.length)}, work));
  return results;
};

/**
 * A list read by page, whole and in order, `most` items of it at most: `pageAt(offset, limit)` answers a page as
 * `{items, total}`. The first says how many there are, and the rest are read side by side. A page can hold
 * fewer than were asked for, so a part goes on from where its last page ended.
 */
export const everyPage = async (pageAt, limit, most = Infinity) => {
  const {items, total = items.length} = await pageAt(0, Math.min(limit, most));
  const end = Math.min(total, most);
  const starts = [];
  for (let start = items.length; start > 0 && start < end; start += limit) starts.push(start);
  const parts = await pool(
    starts.map(start => async () => {
      const held = [];
      const size = Math.min(limit, end - start);
      while (held.length < size) {
        const page = await pageAt(start + held.length, size - held.length);
        if (page.items.length === 0) break;
        held.push(...page.items);
      }
      return held;
    })
  );
  return items.concat(...parts);
};

/**
 * Answers `body(run)`, whose `run(job)` starts a job, a function that answers a promise, once fewer than
 * `width` are at work, in the order they came. Once `body` has failed, a job that still waits never starts.
 */
export const gated = async (width, body) => {
  const waiting = [];
  let atWork = 0;
  const next = () => {
    while (atWork < width && waiting.length > 0) {
      ++atWork;
      waiting.shift()();
    }
  };
  const run = async job => {
    await new Promise(resolve => {
      waiting.push(resolve);
      next();
    });
    try {
      return await job();
    } finally {
      --atWork;
      next();
    }
  };
  try {
    return await body(run);
  } catch (error) {
    waiting.length = 0;
    throw error;
  }
};
