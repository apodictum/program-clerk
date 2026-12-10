// Issue keys in a checkout's recent history, for `/pc trackers` to propose the Linear or Jira tracker
// a project's work is filed in: each key's prefix, how often it appears, and the tracker's address
// when a commit message links to one. It reads git alone, and asks no tracker anything.

import {execFile} from 'node:child_process';

export const COMMITS = 500;
// A prefix seen fewer times than this, with no link to its tracker, is noise.
const SEEN_MIN = 3;
const EXAMPLES = 3;
const GIT_MS = 15_000;

// A key in a message is upper case; a branch's is often lower case, as Linear names branches.
// A key follows no letter, digit, or hyphen, so a range such as `A-Z0-9` is no key.
const MESSAGE_KEY = /(?:^|[^\w-])([A-Z][A-Z0-9]{1,9})-([1-9]\d{0,5})\b/g;
const BRANCH_KEY = /(?:^|[/_-])([A-Za-z][A-Za-z0-9]{1,9})-([1-9]\d{0,5})(?=$|[/_-])/g;
const JIRA_LINK = /\bhttps?:\/\/[^\s<>()"'`]+?\/browse\/([A-Z][A-Z0-9]{1,9})-[1-9]\d*/g;
const LINEAR_LINK =
  /\bhttps:\/\/linear\.app\/([\w-]+)\/issue\/([A-Za-z][A-Za-z0-9]{1,9})-[1-9]\d*/g;

// Names written like keys that are standards, encodings, hashes, licenses, models, or references to a
// forge.
const NOT_KEYS = new Set([
  'AES',
  'AGPL',
  'BSD',
  'CC',
  'CVE',
  'CWE',
  'ECMA',
  'ES',
  'GH',
  'GHSA',
  'GPL',
  'GPT',
  'HTTP',
  'IEEE',
  'ISO',
  'LGPL',
  'MPL',
  'MR',
  'PEP',
  'PR',
  'RFC',
  'RSA',
  'SHA',
  'SSL',
  'TLS',
  'UTF',
  'WCAG'
]);

// A bot's branch names a package and its version, never a ticket.
const BOT_BRANCH = /^(?:[^/]+\/)?(?:dependabot|renovate)\//;

const RECORD = '\u001e';

/** Runs git in `top`; a failure is said, never read as no history. */
export const runGit = (top, args) =>
  new Promise((resolve, reject) => {
    execFile(
      'git',
      ['-C', top, ...args],
      {encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: GIT_MS, windowsHide: true},
      (err, stdout, stderr) => {
        if (err) reject(new Error(`git ${args[0]} failed: ${stderr.trim() || err.message}`));
        else resolve(stdout);
      }
    );
  });

/**
 * The issue-key prefixes in the last `commits` commits' messages and in the branch names, most
 * seen first: `{prefix, mentions, keys, examples, branches, tracker}`, `tracker` being
 * `{kind, url}` when a message links to the key on Jira or Linear. A prefix a message never names
 * is left out, since branch names alone are too often versions.
 */
export const scanKeys = async (top, {commits = COMMITS, git = runGit} = {}) => {
  const log = await git(top, ['log', '-n', String(commits), `--format=%B%x1e`]);
  const refs = await git(top, [
    'for-each-ref',
    '--format=%(refname:short)',
    'refs/heads',
    'refs/remotes'
  ]);
  const found = new Map();
  const entryOf = prefix => {
    if (!found.has(prefix))
      found.set(prefix, {prefix, mentions: 0, keys: new Set(), branches: 0, tracker: null});
    return found.get(prefix);
  };
  for (const message of log.split(RECORD)) {
    for (const [, prefix, number] of message.matchAll(MESSAGE_KEY)) {
      if (NOT_KEYS.has(prefix)) continue;
      const entry = entryOf(prefix);
      ++entry.mentions;
      entry.keys.add(`${prefix}-${number}`);
    }
    for (const [link, prefix] of message.matchAll(JIRA_LINK))
      entryOf(prefix).tracker ??= {kind: 'jira', url: link.slice(0, link.lastIndexOf('/browse/'))};
    for (const [link, workspace, prefix] of message.matchAll(LINEAR_LINK)) {
      const entry = entryOf(prefix.toUpperCase());
      entry.keys.add(link.slice(link.lastIndexOf('/') + 1).toUpperCase());
      entry.tracker ??= {kind: 'linear', url: `https://linear.app/${workspace}`};
    }
  }
  for (const branch of refs.split(/\r?\n/)) {
    if (!branch || BOT_BRANCH.test(branch)) continue;
    for (const [, prefix] of branch.matchAll(BRANCH_KEY)) {
      const entry = found.get(prefix.toUpperCase());
      if (entry) ++entry.branches;
    }
  }
  return [...found.values()]
    .filter(e => e.keys.size > 0 && (e.mentions >= SEEN_MIN || e.tracker !== null))
    .map(({keys, ...e}) => ({
      ...e,
      keys: keys.size,
      examples: [...keys]
        .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))
        .slice(0, EXAMPLES)
    }))
    .sort((a, b) => b.mentions - a.mentions || a.prefix.localeCompare(b.prefix));
};

/** One line a prefix, as `/pc trackers` shows it before asking. */
export const scanLine = e =>
  `${e.prefix}: ${e.mentions} mentions of ${e.keys} keys (${e.examples.join(', ')})${e.branches ? `, ${e.branches} branches` : ''}${e.tracker ? `; ${e.tracker.kind} at ${e.tracker.url}` : ''}`;
