// A checkout's state (git, and npm for a public package) against the baseline in the project's
// `state.md`: commits, tags, and publishes since it, the branch against its upstream, the working
// tree, and git tags against npm's versions.

import {execFile} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {addressOf} from './checkout.mjs';

const REGISTRY = 'https://registry.npmjs.org';
const RECONCILE_WINDOW = 10;
const RECONCILE_SHOWN = 6;
const COMMITS_SHOWN = 10;
const FILES_CHARS = 200;
const GIT_MS = 15_000;

/**
 * git in `top`: its output, or null where it exits with a status, git's answer for "none". Any other
 * failure (a stall past `ms`, a signal, no git, output past the buffer), or a status from a command
 * that always answers (`none: false`), rejects: a snapshot never reads a failure as "none".
 */
export const gitIn =
  (top, ms = GIT_MS) =>
  (args, {none = true} = {}) =>
    new Promise((resolve, reject) => {
      execFile(
        'git',
        ['-C', top, ...args],
        {encoding: 'utf8', maxBuffer: 1 << 24, timeout: ms, windowsHide: true},
        (err, stdout) => {
          if (!err) return resolve(stdout.replace(/\r?\n$/, ''));
          // An exit status is the one failure whose `code` is a number.
          const exited = Number.isInteger(err.code);
          if (exited && none) return resolve(null);
          const how = exited ? `exited with status ${err.code}` : 'did not answer';
          reject(new Error(`git ${how}: git -C ${top} ${args.join(' ')}`, {cause: err}));
        }
      );
    });

const linesOf = text => (text ? text.split(/\r?\n/).filter(line => line.length > 0) : []);

/** The JSON block of a baseline note; null when it has none or it does not parse. */
export const baselineOf = markdown => {
  const lines = markdown.split(/\r?\n/);
  const start = lines.indexOf('```json');
  if (start < 0) return null;
  const end = lines.indexOf('```', start + 1);
  let baseline;
  try {
    baseline = JSON.parse(lines.slice(start + 1, end < 0 ? undefined : end).join('\n'));
  } catch {
    return null;
  }
  // a baseline written before the camelCase names keeps its old one until the next /wrap
  if (baseline?.lastChecked === undefined && baseline?.last_checked !== undefined) {
    const {last_checked: lastChecked, ...rest} = baseline;
    return {...rest, lastChecked};
  }
  return baseline;
};

const npmNameOf = top => {
  const file = join(top, 'package.json');
  if (!existsSync(file)) return '';
  try {
    const manifest = JSON.parse(readFileSync(file, 'utf8'));
    return manifest.private === true ? '' : (manifest.name ?? '');
  } catch {
    return '';
  }
};

/**
 * A package's published versions in publish order; [] when the registry has no such package. Any
 * other answer, or none, rejects.
 */
export const npmVersions = async (name, fetchImpl = fetch) => {
  let response;
  try {
    response = await fetchImpl(`${REGISTRY}/${name.replace('/', '%2F')}`, {
      headers: {accept: 'application/vnd.npm.install-v1+json'},
      signal: AbortSignal.timeout(15_000)
    });
  } catch (err) {
    throw new Error(`npm's registry did not answer for ${name}`, {cause: err});
  }
  if (response.status === 404) return [];
  if (!response.ok) throw new Error(`npm's registry answered ${response.status} for ${name}`);
  return Object.keys((await response.json()).versions ?? {});
};

const statusOf = porcelain => {
  const tree = {modified: [], staged: [], untracked: []};
  for (const line of linesOf(porcelain)) {
    const [x, y, path] = [line[0], line[1], line.slice(3)];
    if (x === '?' && y === '?') tree.untracked.push(path);
    if (x === 'M' || y === 'M') tree.modified.push(path);
    if ('ADR'.includes(x) || (x === ' ' && y === 'D')) tree.staged.push(path);
  }
  return tree;
};

const upstreamCounts = async git => {
  if ((await git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'])) === null) {
    return {ahead: 0, behind: 0};
  }
  return {
    ahead: Number(await git(['rev-list', '--count', '@{u}..HEAD'], {none: false})),
    behind: Number(await git(['rev-list', '--count', 'HEAD..@{u}'], {none: false}))
  };
};

// npm's registry is a service outside the checkout, down at times: its failure is kept for the
// caller to say, never read as no versions.
const npmOf = (name, versionsOf) =>
  versionsOf(name).then(
    versions => ({versions, failure: null}),
    failure => ({versions: null, failure})
  );

/**
 * `Promise.all` that waits for every read before it throws the first failure: Windows refuses to
 * remove a folder that a live git works in.
 */
const allEnded = async reads => {
  const results = await Promise.allSettled(reads);
  const failed = results.find(result => result.status === 'rejected');
  if (failed) throw failed.reason;
  return results.map(result => result.value);
};

/**
 * The checkout as a baseline records it, with what the report needs beside it; `npmFailure` is why
 * npm's versions could not be read, and the snapshot's are null then.
 */
export const currentOf = async ({top, project, now = new Date(), versionsOf = npmVersions}) => {
  const git = gitIn(top);
  const npmName = npmNameOf(top);
  const [remote, head, subject, date, branch, tags, status, stashes, submodules, counts, npm] =
    await allEnded([
      git(['config', '--get', 'remote.origin.url']),
      git(['rev-parse', 'HEAD']),
      git(['log', '-1', '--format=%s']),
      git(['log', '-1', '--format=%cs']),
      git(['rev-parse', '--abbrev-ref', 'HEAD']),
      git(['tag', '-l', '--sort=-creatordate'], {none: false}),
      git(['status', '--porcelain'], {none: false}),
      git(['stash', 'list'], {none: false}),
      existsSync(join(top, '.gitmodules')) ? git(['submodule', 'status'], {none: false}) : '',
      upstreamCounts(git),
      npmName ? npmOf(npmName, versionsOf) : null
    ]);
  const unpushed =
    counts.ahead > 0
      ? linesOf(await git(['log', '@{u}..HEAD', '--format=%h %s'], {none: false}))
      : [];
  const subs = {};
  for (const line of linesOf(submodules)) {
    const [sha, name] = line.trim().split(/\s+/);
    subs[name] = {head: sha.replace(/^[-+]/, '')};
  }
  return {
    snapshot: {
      project,
      lastChecked: now.toISOString().replace(/\.\d{3}Z$/, 'Z'),
      repo: {
        remote: remote ?? '',
        branch: branch ?? '',
        head: {sha: head ?? '', subject: subject ?? '', date: date ?? ''},
        tags: linesOf(tags)
      },
      submodules: subs,
      publishable: {
        npm:
          npm === null
            ? null
            : {name: npmName, latest: npm.versions?.at(-1) ?? null, versions: npm.versions}
      }
    },
    npmFailure: npm?.failure ?? null,
    ...counts,
    unpushed,
    tree: statusOf(status),
    stashes: linesOf(stashes).length
  };
};

const versionKey = v => v.split('.').map(part => (/^\d+$/.test(part) ? Number(part) : -1));

const byVersion = (a, b) => {
  const [ka, kb] = [versionKey(a), versionKey(b)];
  for (let i = 0; i < Math.max(ka.length, kb.length); ++i) {
    const d = (ka[i] ?? -Infinity) - (kb[i] ?? -Infinity);
    if (d !== 0) return d;
  }
  return 0;
};

/**
 * The version a tag releases for the package `name`, or null: `1.2.3`, `v1.2.3`, or the package's
 * name, with its scope or without, then `-` or `@` (`pkg-1.2.3`, `@scope/pkg@1.2.3`).
 */
const releaseOf = (tag, name) => {
  const prefixes = ['', 'v'];
  if (name) {
    for (const base of new Set([name, name.replace(/^@[^/]+\//, '')]))
      prefixes.push(`${base}-`, `${base}@`);
  }
  for (const prefix of prefixes) {
    const rest = tag.slice(prefix.length);
    if (tag.startsWith(prefix) && /^\d+\.\d+\.\d+/.test(rest)) return rest;
  }
  return null;
};

/**
 * The tags and npm versions of the latest releases that do not match: one window over both lists,
 * since two lists cut apart misalign where one side has a gap. `name` is the package's, whose own
 * prefix a monorepo's tags carry.
 */
export const reconcileLines = (tags, versions, name = '') => {
  if (versions.length === 0) return [];
  const tagOf = new Map();
  for (const tag of tags) {
    const version = releaseOf(tag, name);
    if (version !== null && !tagOf.has(version)) tagOf.set(version, tag);
  }
  const window = [...new Set([...tagOf.keys(), ...versions])]
    .sort(byVersion)
    .reverse()
    .slice(0, RECONCILE_WINDOW);
  const lines = [];
  for (const v of window) {
    if (!versions.includes(v)) lines.push(`tag ${tagOf.get(v)}: no matching npm publish`);
    else if (!tagOf.has(v)) lines.push(`npm ${v}: no matching git tag`);
  }
  if (lines.length <= RECONCILE_SHOWN) return lines;
  const more = lines.length - RECONCILE_SHOWN;
  return [...lines.slice(0, RECONCILE_SHOWN), `(+${more} more; compare git tag with npm view)`];
};

// Two forms of one address (SSH and HTTPS) are no change; an address `addressOf` cannot read, such
// as a local path, changes with its text.
const remoteChanged = (old, now) =>
  old !== now && (addressOf(old) === '' || addressOf(old) !== addressOf(now));

const driftLines = async (git, baseline, snapshot) => {
  if (baseline === null) return ['(no baseline recorded yet)'];
  const lines = [];
  const oldRemote = baseline.repo?.remote ?? '';
  const newRemote = snapshot.repo.remote;
  const movedRemote = remoteChanged(oldRemote, newRemote);
  if (movedRemote) {
    lines.push(`remote changed ${oldRemote || '(none)'} → ${newRemote || '(none)'}`);
  }
  const oldHead = baseline.repo?.head?.sha ?? '';
  const newHead = snapshot.repo.head.sha;
  if (oldHead && oldHead !== newHead) {
    const commits = linesOf(await git(['log', `${oldHead}..HEAD`, '--oneline'])).slice(
      0,
      COMMITS_SHOWN
    );
    if (commits.length > 0) lines.push(...commits.map(line => `commit: ${line}`));
    else {
      const why = movedRemote ? ', as expected with a new remote' : '; a rebase or a reset?';
      lines.push(
        `HEAD moved ${oldHead.slice(0, 7)} → ${newHead.slice(0, 7)} (no forward history${why})`
      );
    }
  }
  const oldTags = new Set(baseline.repo?.tags ?? []);
  for (const tag of snapshot.repo.tags) if (!oldTags.has(tag)) lines.push(`tag: +${tag}`);
  const recorded = baseline.publishable?.npm?.versions;
  if (recorded !== null) {
    const oldVersions = new Set(recorded ?? []);
    for (const v of snapshot.publishable.npm?.versions ?? []) {
      if (!oldVersions.has(v)) lines.push(`npm: +${v} published`);
    }
  }
  for (const [name, {head}] of Object.entries(snapshot.submodules)) {
    const old = baseline.submodules?.[name]?.head;
    if (old && head && old !== head) {
      lines.push(`submodule ${name}: ${old.slice(0, 7)} → ${head.slice(0, 7)}`);
    }
  }
  return lines;
};

const syncLines = async (top, current) => {
  const lines = [];
  const {ahead, behind} = current;
  if (ahead > 0 || behind > 0) {
    lines.push(`${current.snapshot.repo.branch}: ${ahead} ahead, ${behind} behind upstream`);
    lines.push(...current.unpushed.map(c => `  unpushed: ${c}`));
  }
  if (!existsSync(join(top, '.gitmodules'))) return lines;
  const paths = linesOf(
    await gitIn(top)(['config', '--file', '.gitmodules', '--get-regexp', '^submodule\\..*\\.path$'])
  ).map(line => line.split(/\s+/)[1]);
  for (const sub of paths) {
    const counts = await upstreamCounts(gitIn(join(top, sub)));
    if (counts.ahead > 0 || counts.behind > 0) {
      lines.push(`${sub}: ${counts.ahead} ahead, ${counts.behind} behind upstream`);
    }
  }
  return lines;
};

const treeLines = ({tree, stashes}) => {
  const lines = [];
  for (const [what, files] of Object.entries(tree)) {
    if (files.length > 0) {
      lines.push(`${what} (${files.length}): ${files.join(', ').slice(0, FILES_CHARS)}`);
    }
  }
  if (stashes > 0) lines.push(`stash entries: ${stashes}`);
  return lines;
};

const section = (title, lines) =>
  lines.length === 0 ? [] : [`${title}:`, ...lines.map(line => `  ${line}`)];

// The baseline's npm record of `name`, or null when it holds no versions of it.
const recordedNpm = (baseline, name) => {
  const npm = baseline?.publishable?.npm;
  return npm?.name === name && Array.isArray(npm.versions) ? npm : null;
};

const unreadLine = (failure, baseline, name) => {
  const kept = recordedNpm(baseline, name);
  if (kept === null) {
    return `npm: cannot get the latest data (${failure.message}), and the baseline holds no record of it`;
  }
  const latest = kept.latest === null ? 'no published version' : `${kept.latest} as the latest`;
  return `npm: cannot get the latest data (${failure.message}); the baseline recorded ${latest}, at ${baseline.lastChecked}`;
};

// What the report cannot compare for npm, said apart from what moved.
const npmWarning = (current, baseline) => {
  const npm = current.snapshot.publishable.npm;
  if (current.npmFailure !== null) return unreadLine(current.npmFailure, baseline, npm.name);
  if (npm !== null && baseline?.publishable?.npm?.versions === null) {
    return 'npm: the baseline recorded no versions, so none can be compared';
  }
  return null;
};

/**
 * The report on a checkout against its baseline note's text (null when there is none): `drifted`
 * when it has a difference to say, `report`, its text, and `warning`, a line on what it could not
 * compare, or null.
 */
export const driftReport = async ({top, project, baselineText, now, versionsOf}) => {
  const current = await currentOf({top, project, now, versionsOf});
  const baseline = baselineText === null ? null : baselineOf(baselineText);
  const {snapshot} = current;
  const report = [
    ...section('DRIFT since last baseline', await driftLines(gitIn(top), baseline, snapshot)),
    ...section('LOCAL vs REMOTE', await syncLines(top, current)),
    ...section('WORKING TREE', treeLines(current)),
    ...section(
      'RECONCILE tags ↔ npm',
      reconcileLines(
        snapshot.repo.tags,
        snapshot.publishable.npm?.versions ?? [],
        snapshot.publishable.npm?.name ?? ''
      )
    )
  ];
  const warning = npmWarning(current, baseline);
  if (report.length > 0) return {drifted: true, report: report.join('\n'), snapshot, warning};
  return {
    drifted: false,
    report: `project "${project}": matches its baseline; tree clean; last checked ${snapshot.lastChecked}`,
    snapshot,
    warning
  };
};

/** The state note a checkout's baseline is kept in, as the API writes a note. */
export const baselineNote = (project, snapshot) => ({
  frontmatter: {
    title: `${project} — state snapshot`,
    type: 'state',
    tags: ['state', 'snapshot', project]
  },
  body: `The checkout's state when a session last ended with \`/wrap\`, which writes this note; \`/pickup\` reports what moved since.\n\n## Baseline snapshot\n\n\`\`\`json\n${JSON.stringify(snapshot, null, 2)}\n\`\`\`\n`
});

// The stored baseline, or null when there is none; any other answer stops the write, since what it
// would replace is unknown.
const storedBaseline = async (api, project) => {
  const answer = await api(`/notes/projects/${project}/state.md`);
  if (answer?.status === 404) return null;
  if (answer?.status !== 200) {
    throw new Error(`the baseline could not be read: ${answer?.status ?? 'no answer'}`);
  }
  return baselineOf(answer.text);
};

/**
 * Records the checkout's state now as the project's baseline; answers the write's answer with
 * `warning`. When npm's registry does not answer, the baseline keeps the versions it recorded, and
 * `warning` says so.
 */
export const refreshBaseline = async ({api, top, project, now, versionsOf}) => {
  const current = await currentOf({top, project, now, versionsOf});
  const {snapshot} = current;
  let warning = null;
  if (current.npmFailure !== null) {
    const {name} = snapshot.publishable.npm;
    const baseline = await storedBaseline(api, project);
    const kept = recordedNpm(baseline, name);
    if (kept !== null) snapshot.publishable.npm = kept;
    warning = unreadLine(current.npmFailure, baseline, name);
  }
  const answer = await api(`/notes/projects/${project}/state.md`, {
    method: 'PUT',
    body: baselineNote(project, snapshot)
  });
  return answer === null ? null : {...answer, warning};
};
