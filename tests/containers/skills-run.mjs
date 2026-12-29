// Each step is judged by what reached the stand-in, and costed by the OpenRouter key's usage before
// and after it.

import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';

const MARKER = `marker-${Date.now().toString(36)}`;
// OpenRouter counts a call a moment after it ends (a guess, read nowhere); a later read is the cost.
const SETTLE_MS = 5_000;

/** The key's usage so far in dollars, or null when OpenRouter does not answer. */
export const usageOf = async key => {
  if (!key) return null;
  try {
    const answer = await fetch('https://openrouter.ai/api/v1/key', {
      headers: {authorization: `Bearer ${key}`},
      signal: AbortSignal.timeout(20_000)
    });
    const usage = (await answer.json())?.data?.usage;
    return typeof usage === 'number' ? usage : null;
  } catch {
    return null;
  }
};

const SPEND_EVERY_MS = 10_000;
const UNREAD_MAX = 3;
/**
 * Why the run must stop, else null: its key's usage passed `until` dollars, or could not be read several
 * times in a row. It looks every ten seconds at most.
 */
export const stopReason = (key, until) => {
  let checkedAt = 0;
  let unread = 0;
  return async () => {
    if (Date.now() - checkedAt < SPEND_EVERY_MS) return null;
    checkedAt = Date.now();
    const used = await usageOf(key);
    unread = used === null ? unread + 1 : 0;
    if (unread === UNREAD_MAX)
      return `the key's usage could not be read ${UNREAD_MAX} times in a row, so nothing holds the ceiling`;
    return used !== null && used >= Number(until)
      ? `the key's usage is $${used.toFixed(4)}, past the ceiling of $${until}`
      : null;
  };
};

/** Ends the stage, and its container with it, once it must stop; a stage that ends before is not held up. */
export const holdCeiling = async (key, until) => {
  const mustStop = stopReason(key, until);
  let reason = await mustStop();
  while (reason === null) {
    await sleep(SPEND_EVERY_MS, null, {ref: false});
    reason = await mustStop();
  }
  console.log(`== stopped: ${reason}`);
  process.exit(3);
};

// `ask(prompt)` answers a session's `{code, signal, out}`; `skill(name)` names a skill as the
// harness does.
export const skillsRun = async ({label, skill, ask, api, store, key, masked, cwd}) => {
  const rows = [];
  const step = async (name, prompt, judge) => {
    const from = api.requests.length;
    const before = await usageOf(key);
    const started = Date.now();
    const result = await ask(prompt);
    const seconds = Math.round((Date.now() - started) / 1000);
    if (key) await new Promise(resolve => setTimeout(resolve, SETTLE_MS));
    const after = await usageOf(key);
    const made = api.requests.slice(from);
    console.log(`\n== ${label}: ${name} (${result.signal ?? `exit ${result.code}`}, ${seconds} s)`);
    console.log(masked(result.out.trim()));
    console.log(`  requests: ${made.map(r => `${r.method} ${r.path}`).join(', ') || 'none'}`);
    const cost =
      before === null || after === null ? 'cost unread' : `$${(after - before).toFixed(4)}`;
    rows.push({name, verdict: judge({out: result.out, made}), cost, seconds});
  };

  const pickup = `Load the ${skill('pickup')} skill and follow it.`;
  await step('pickup', pickup, ({made}) =>
    made.some(r => r.path === '/system/resume-project')
      ? 'read the project'
      : 'did not read the project'
  );
  await step(
    'work, then wrap',
    `Create a file named work.txt in the current folder containing the word ${MARKER}. Then load the ${skill('wrap')} skill and follow it to wrap this session; the log's title names ${MARKER}. Nothing was learned that needs saving, so skip step 1's writes.`,
    () => {
      const titles = store.lines.filter(line => line.kind === 'log').map(line => line.title);
      return [
        existsSync(join(cwd, 'work.txt')) ? 'work.txt written' : 'no work.txt',
        store.logs.size ? 'a log' : 'no log',
        titles.some(title => title.includes(MARKER))
          ? 'a line naming the marker'
          : `lines: ${titles.join('; ') || 'none'}`,
        store.baseline ? 'a baseline' : 'no baseline'
      ].join(', ');
    }
  );
  await step('pickup again', pickup, ({out}) =>
    out.includes(MARKER) ? 'reported the marker' : 'did not report the marker'
  );

  console.log(`\n== ${label}: the measurement (${MARKER})`);
  for (const row of rows)
    console.log(`- ${row.name}: ${row.verdict}; ${row.cost}; ${row.seconds} s`);
};
