// How well a model follows the plugin's skills in a harness: three sessions on the stand-in that keeps
// the wrap's writes (`wrapStandIn`), loading the pickup skill, then a small piece of work and the wrap
// skill, then the pickup skill again, whose digest should name the wrap's marker. Each step is judged
// by what reached the stand-in, and costed by the OpenRouter key's usage before and after it.

import {existsSync} from 'node:fs';
import {join} from 'node:path';

const MARKER = `marker-${Date.now().toString(36)}`;
// OpenRouter counts a call a moment after it ends (a guess, read nowhere); a later read is the cost.
const SETTLE_MS = 5_000;

// The key's usage so far in dollars, or null when OpenRouter does not answer.
const usageOf = async key => {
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

/**
 * Runs the three steps with `ask(prompt)` (a session's `{code, signal, out}`), the skills named by
 * `skill(name)`, and prints each step's output, requests, judgment, cost, and time, then the table.
 */
export const skillsRun = async ({label, skill, ask, api, store, key, masked, cwd}) => {
  const rows = [];
  const step = async (name, prompt, judge) => {
    const from = api.requests.length;
    const before = await usageOf(key);
    const started = Date.now();
    const result = await ask(prompt);
    const seconds = Math.round((Date.now() - started) / 1000);
    await new Promise(resolve => setTimeout(resolve, SETTLE_MS));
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
