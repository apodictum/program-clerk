import {readFileSync} from 'node:fs';
import test from 'tape-six';
import {HARNESSES, harnessOf} from '../plugins/program-clerk/scripts/lib/harness.mjs';
import {
  NODE_MIN,
  missingGit,
  oldNodeAnswer,
  oldNodeLine
} from '../plugins/program-clerk/scripts/lib/needs.mjs';
import {unreadLine} from '../plugins/program-clerk/scripts/lib/lease.mjs';
import {ON_SCREEN} from '../plugins/program-clerk/scripts/lib/on-screen.mjs';

const textOf = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('a Node.js older than the plugin needs is named, with what to install', t => {
  const line = oldNodeLine('18.19.1');
  t.matchString(line, /^\[pc\] Node\.js 18\.19\.1 /);
  t.matchString(line, new RegExp(`Node\\.js ${NODE_MIN} or later from https://nodejs\\.org`));
  t.equal(oldNodeLine(`${NODE_MIN}.0.0`), '');
  t.equal(oldNodeLine(), '', 'the one that runs the tests will do');
});

test("where no adapter loads, each agent still gets its own form, with the person's text where it shows one", t => {
  const line = oldNodeLine('12.22.9');
  let shown = 0;
  for (const name of HARNESSES) {
    const argv = [`--harness=${name}`];
    const harness = harnessOf(argv, {});
    // grok gives its model no answer of a start, and what waits for a tool's result doesn't load either.
    if (harness.startWaitsForTool) continue;
    const answer = oldNodeAnswer(argv, '12.22.9');
    t.equal(answer, harness.context('SessionStart', line, {plain: ON_SCREEN.oldNode}), name);
    if (answer.includes(ON_SCREEN.oldNode)) ++shown;
  }
  t.equal(shown, 4, 'Claude Code, Codex, and both versions of OpenCode');
  t.equal(oldNodeAnswer([], '12.22.9'), oldNodeAnswer(['--harness=claude-code'], '12.22.9'));
  t.equal(oldNodeAnswer([], `${NODE_MIN}.0.0`), '', 'nothing on one that will do');
});

test("the version is the README's and the oldest CI runs", t => {
  const named = [...textOf('README.md').matchAll(/Node\.js (\d+) or\s+later/g)].map(m => +m[1]);
  t.ok(named.length > 0);
  t.deepEqual([...new Set(named)], [NODE_MIN]);
  const tested = /node-version: \[([\d, ]+)\]/.exec(textOf('.github/workflows/tests.yml'))[1];
  t.equal(Math.min(...tested.split(',').map(Number)), NODE_MIN);
});

// Node.js 12, a Linux distribution's own for years, reads neither `?.` nor a top-level await.
test('what says it loads on a Node.js too old for the rest', t => {
  for (const name of ['hooks/brief.mjs', 'lib/needs.mjs']) {
    const code = textOf(`plugins/program-clerk/scripts/${name}`).replace(/^\s*\/\/.*$/gm, '');
    t.notOk(/\?\.|\?\?|\|\|=|&&=|\bawait\b|\d_\d/.test(code), name);
    t.deepEqual(
      [...code.matchAll(/^import .* from '([^']+)'/gm)].map(m => m[1]),
      name === 'hooks/brief.mjs' ? ['../lib/needs.mjs'] : [],
      `${name} loads nothing else first`
    );
  }
});

test('a missing git is told as one, and any other failure as it was', t => {
  const missing = new Error('git did not answer: git -C /x status', {
    cause: Object.assign(new Error('spawnSync git ENOENT'), {code: 'ENOENT'})
  });
  t.ok(missingGit(missing));
  t.matchString(unreadLine(missing), /^\[pc\] git is not on this machine's PATH/);
  t.matchString(unreadLine(missing), /https:\/\/git-scm\.com/);
  const slow = new Error('git did not answer: git -C /x status', {
    cause: Object.assign(new Error('timed out'), {code: 'ETIMEDOUT'})
  });
  t.notOk(missingGit(slow) || missingGit(new Error('x')));
  t.matchString(unreadLine(slow), /the next tool call tries the claim again/);
});
