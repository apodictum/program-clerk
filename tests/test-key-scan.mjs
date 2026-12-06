// The issue-key scan `/pc trackers` offers: prefixes from a checkout's commit messages and branch
// names, a tracker's address from a link to it, and the names that only look like keys left out.

import {join} from 'node:path';
import test from 'tape-six';
import {scanKeys, scanLine} from '../plugins/program-clerk/scripts/lib/key-scan.mjs';
import {git, makeRepo, removeAll, scratch} from './helpers.mjs';

const commit = (top, message) => git(top, 'commit', '-q', '--allow-empty', '-m', message);

test('prefixes from messages and branches, with the tracker a link names', async t => {
  const dir = scratch();
  try {
    const top = makeRepo(join(dir, 'r'));
    commit(top, 'ENG-12: fix the login');
    commit(top, 'ENG-12 follow-up\n\nFixes https://linear.app/acme/issue/ENG-14/sign-out');
    commit(top, 'VS-7 done');
    commit(top, 'Part of VS-8, see https://acme.atlassian.net/browse/VS-8');
    commit(top, 'ABC-1 once, and no link');
    commit(top, 'UTF-8, SHA-256, CVE-2024-1234, PR-12, GH-3, GPT-6, and a range [A-Z0-9]-chars');
    commit(top, 'UTF-8 again, CVE-2025-1, PR-13, GH-4, GPT-6, [A-Z0-9]');
    commit(top, 'UTF-8 a third time, PR-14, GPT-6, [A-Z0-9]');
    git(top, 'branch', 'eng-15-new-thing');
    git(top, 'branch', 'dependabot/npm_and_yarn/eng-2');
    git(top, 'branch', 'release-2');
    const found = await scanKeys(top);
    t.deepEqual(
      found.map(e => [e.prefix, e.mentions, e.keys, e.branches, e.tracker]),
      [
        ['ENG', 3, 2, 1, {kind: 'linear', url: 'https://linear.app/acme'}],
        ['VS', 3, 2, 0, {kind: 'jira', url: 'https://acme.atlassian.net'}]
      ],
      "a link names the tracker; a bot's branch and a prefix no message names add nothing; a tie goes by name"
    );
    t.deepEqual(found[0].examples, ['ENG-14', 'ENG-12'], 'the newest numbers first');
    t.equal(
      scanLine(found[1]),
      'VS: 3 mentions of 2 keys (VS-8, VS-7); jira at https://acme.atlassian.net'
    );
    t.deepEqual(
      (await scanKeys(top, {commits: 2})).map(e => e.prefix),
      [],
      'only the last commits are read'
    );
  } finally {
    removeAll(dir);
  }
});

test('a prefix seen three times stands without a link; a git that fails is said', async t => {
  const dir = scratch();
  try {
    const top = makeRepo(join(dir, 'r'));
    for (const n of [1, 2, 3]) commit(top, `KAFKA-${n}: a change`);
    const [kafka] = await scanKeys(top);
    t.deepEqual([kafka.prefix, kafka.mentions, kafka.tracker], ['KAFKA', 3, null]);
    t.equal(scanLine(kafka), 'KAFKA: 3 mentions of 3 keys (KAFKA-3, KAFKA-2, KAFKA-1)');
    await t.rejects(scanKeys(join(dir, 'missing')), /git log failed/);
  } finally {
    removeAll(dir);
  }
});
