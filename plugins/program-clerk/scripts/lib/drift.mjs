import {execFile} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {STATUS, addressOf, submodulesOf, withoutSecret} from './checkout.mjs';

const REGISTRY = 'https://registry.npmjs.org';
const RECONCILE_WINDOW = 10;
const RECONCILE_SHOWN = 6;
const COMMITS_SHOWN = 10;
const FILES_CHARS = 200;
const GIT_MS = 15_000;

// Null where git exits with a status, its answer for "none". Any other failure, or a status from a
// command that always answers (`none: false`), rejects: never read one as "none".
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

// `{versions, latest}`, with the version npm tags `latest`; no versions only when the registry has no such
// package. Any other answer, or none, rejects.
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
  if (response.status === 404) return {versions: [], latest: null};
  if (!response.ok) throw new Error(`npm's registry answered ${response.status} for ${name}`);
  const {versions = {}, 'dist-tags': tags} = await response.json();
  return {versions: Object.keys(versions), latest: tags?.latest ?? null};
};

const UNMERGED = /^(?:U.|.U|AA|DD)$/;

// A code's first column is the index's change, and its second the working tree's. A submodule on another
// commit is in git's own answer already.
const statusOf = (porcelain, submodules) => {
  const tree = {'in conflict': [], modified: [], staged: [], untracked: []};
  for (const line of linesOf(porcelain)) {
    const [code, path] = [line.slice(0, 2), line.slice(3)];
    if (code === '??') tree.untracked.push(path);
    else if (UNMERGED.test(code)) tree['in conflict'].push(path);
    else {
      if (code[0] !== ' ') tree.staged.push(path);
      if (code[1] !== ' ') tree.modified.push(path);
    }
  }
  tree.modified.push(...submodules.filter(path => !tree.modified.includes(path)));
  return tree;
};

const upstreamCounts = async git => {
  if ((await git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'])) === null) {
    return {ahead: 0, behind: 0};
  }
  const counts = await git(['rev-list', '--left-right', '--count', '@{u}...HEAD'], {none: false});
  const [behind, ahead] = counts.split('\t').map(Number);
  return {ahead, behind};
};

const inSubmodule = (top, {path, as}) => {
  const git = gitIn(join(top, path));
  return (args, options) => git([...as, ...args], options);
};

// Each one's commit, the one checked out, or with no repository here the one on record, and whether
// it has changes of its own.
const readSubmodules = async (top, git, submodules) => {
  const heads = {};
  const changed = [];
  for (const submodule of submodules) {
    const {path, as, quiet} = submodule;
    const own = as && inSubmodule(top, submodule);
    const head =
      (own && (await own(['rev-parse', '--verify', '-q', 'HEAD']))) ||
      /^160000 (\S+)/.exec((await git(['ls-files', '--stage', '--', path])) ?? '')?.[1];
    if (head) heads[path] = {head};
    if (own && !quiet && (await own(STATUS, {none: false}))) changed.push(path);
  }
  return {heads, changed};
};

// npm's registry is a service outside the checkout, down at times: its failure is kept for the
// caller to say, never read as no versions.
const npmOf = (name, versionsOf) =>
  versionsOf(name).then(
    published => ({...published, failure: null}),
    failure => ({versions: null, latest: null, failure})
  );

// Waits for every read before it throws: Windows refuses to remove a folder that a live git works
// in.
const allEnded = async reads => {
  const results = await Promise.allSettled(reads);
  const failed = results.find(result => result.status === 'rejected');
  if (failed) throw failed.reason;
  return results.map(result => result.value);
};

// `npmFailure` is why npm's versions could not be read; the snapshot's are null then.
export const currentOf = async ({top, project, now = new Date(), versionsOf = npmVersions}) => {
  const git = gitIn(top);
  const npmName = npmNameOf(top);
  const submodules = submodulesOf(top);
  const [remote, last, branch, tags, status, stashes, inside, counts, npm] = await allEnded([
    git(['config', '--get', 'remote.origin.url']),
    // Null with no commit yet.
    git(['log', '-1', '--format=%H%x00%cs%x00%s']),
    git(['rev-parse', '--abbrev-ref', 'HEAD']),
    git(['tag', '-l', '--sort=-creatordate'], {none: false}),
    git(STATUS, {none: false}),
    git(['stash', 'list'], {none: false}),
    readSubmodules(top, git, submodules),
    upstreamCounts(git),
    npmName ? npmOf(npmName, versionsOf) : null
  ]);
  const [sha = '', date = '', subject = ''] = last?.split('\0') ?? [];
  const unpushed =
    counts.ahead > 0
      ? linesOf(await git(['log', '@{u}..HEAD', '--format=%h %s'], {none: false}))
      : [];
  return {
    snapshot: {
      project,
      lastChecked: now.toISOString().replace(/\.\d{3}Z$/, 'Z'),
      repo: {
        remote: withoutSecret(remote ?? ''),
        branch: branch ?? '',
        head: {sha, subject, date},
        tags: linesOf(tags)
      },
      submodules: inside.heads,
      publishable: {
        npm: npm && {name: npmName, latest: npm.latest, versions: npm.versions}
      }
    },
    npmFailure: npm?.failure ?? null,
    submodules,
    ...counts,
    unpushed,
    tree: statusOf(status, inside.changed),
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

// `1.2.3`, `v1.2.3`, or the package's name, with its scope or without, then `-` or `@` and the
// version.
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

// One window over both lists, since two lists cut apart misalign where one side has a gap.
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
  const oldRemote = withoutSecret(baseline.repo?.remote ?? '');
  const newRemote = snapshot.repo.remote;
  const movedRemote = remoteChanged(oldRemote, newRemote);
  if (movedRemote) {
    lines.push(`remote changed ${oldRemote || '(none)'} → ${newRemote || '(none)'}`);
  }
  const oldHead = baseline.repo?.head?.sha ?? '';
  const newHead = snapshot.repo.head.sha;
  if (oldHead && oldHead !== newHead) {
    const commits = linesOf(
      await git(['log', `${oldHead}..HEAD`, '--oneline', '-n', String(COMMITS_SHOWN)])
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

const syncLines = async (top, {submodules, ...current}) => {
  const lines = [];
  const {ahead, behind} = current;
  if (ahead > 0 || behind > 0) {
    lines.push(`${current.snapshot.repo.branch}: ${ahead} ahead, ${behind} behind upstream`);
    lines.push(...current.unpushed.map(c => `  unpushed: ${c}`));
  }
  for (const submodule of submodules) {
    if (!submodule.as) continue;
    const counts = await upstreamCounts(inSubmodule(top, submodule));
    if (counts.ahead > 0 || counts.behind > 0) {
      lines.push(`${submodule.path}: ${counts.ahead} ahead, ${counts.behind} behind upstream`);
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

// `warning` is a line on what could not be compared, or null, and `read` what `refreshBaseline` takes to
// write the baseline of this report with no second read.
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
  const read = {current, baseline};
  if (report.length > 0) return {drifted: true, report: report.join('\n'), snapshot, warning, read};
  return {
    drifted: false,
    report: `project "${project}": matches its baseline; tree clean; last checked ${snapshot.lastChecked}`,
    snapshot,
    warning,
    read
  };
};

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

// When npm's registry does not answer, the baseline keeps the versions it recorded, and `warning`
// says so. `read` is what a report just read, for a caller that has one.
export const refreshBaseline = async ({api, top, project, now, versionsOf, read = null}) => {
  const current = read?.current ?? (await currentOf({top, project, now, versionsOf}));
  const {snapshot} = current;
  let warning = null;
  if (current.npmFailure !== null) {
    const {name} = snapshot.publishable.npm;
    const baseline = read ? read.baseline : await storedBaseline(api, project);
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
