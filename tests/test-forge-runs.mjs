import {existsSync, readdirSync, utimesSync} from 'node:fs';
import {join} from 'node:path';
import test from 'tape-six';
import {
  keepShown,
  mergeEvents,
  newRuns,
  shownRuns
} from '../plugins/program-clerk/scripts/lib/forge-runs.mjs';
import {removeAll, scratch} from './helpers.mjs';

const NOW = new Date('2026-12-12T18:00:00Z');
const run = (collectedAt, mode = 'fleet', events = []) => ({
  collectedAt,
  mode,
  repos: [{repo: 'o/r', project: 'p', events}]
});
const at = day => `2026-12-${day}T14:00:00.000Z`;

/** The months' files as an API serves them, and the paths it was asked for. */
const stored = months => {
  const asked = [];
  const api = async path => {
    const month = /\/data\/projects\/p\/data\/github-runs\/(\d{4}-\d\d)\.jsonl$/.exec(path)?.[1];
    asked.push(month);
    if (months[month] === undefined) return {status: 404, text: '{}'};
    if (typeof months[month] === 'number') return {status: months[month], text: '{}'};
    return {status: 200, text: months[month].map(r => `${JSON.stringify(r)}\n`).join('')};
  };
  return {api, asked};
};
const times = ({runs}) => runs.map(r => r.collectedAt);

test('newRuns: the runs past what this machine showed, its own left out', async t => {
  const {api, asked} = stored({
    '2026-11': [run('2026-11-29T14:00:00.000Z'), run('2026-11-30T14:00:00.000Z')],
    '2026-12': [run(at('01')), run(at('02'), 'cwd'), run(at('03'), 'cwd')]
  });
  const shown = {month: '2026-11', lines: 1, own: at('02'), at: '2026-11-29T15:00:00Z'};
  const read = await newRuns(api, 'p', 'github', {shown, from: null, now: NOW});
  t.deepEqual(asked, ['2026-11', '2026-12']);
  t.deepEqual(times(read), ['2026-11-30T14:00:00.000Z', at('01'), at('03')], "a teammate's too");
  t.deepEqual(read.reached, {month: '2026-12', lines: 3});

  const again = await newRuns(api, 'p', 'github', {
    shown: {...read.reached, own: at('04')},
    from: null,
    now: NOW
  });
  t.deepEqual([times(again), again.reached], [[], {month: '2026-12', lines: 3}]);
});

test('newRuns: with no record on this machine, the runs after the last session; with neither, none', async t => {
  const {api, asked} = stored({'2026-12': [run(at('01')), run(at('05')), run(at('12'))]});
  let read = await newRuns(api, 'p', 'github', {
    shown: null,
    from: '2026-12-05T13:59:59Z',
    now: NOW
  });
  t.deepEqual(times(read), [at('05'), at('12')]);
  asked.length = 0;
  read = await newRuns(api, 'p', 'github', {shown: null, from: null, now: NOW});
  t.deepEqual([times(read), read.reached, asked], [[], {month: '2026-12', lines: 3}, ['2026-12']]);
});

test('newRuns: old field names, a broken line, a month with no file, a long absence', async t => {
  const old = {collected_at: at('02'), mode: 'fleet', repos: [{repo: 'o/r', events: []}]};
  const {api, asked} = stored({'2026-12': [old]});
  const broken = async path => {
    const answer = await api(path);
    return answer.status === 200 ? {...answer, text: `{"cut\n${answer.text}`} : answer;
  };
  const read = await newRuns(broken, 'p', 'github', {
    shown: null,
    from: '2020-01-01T00:00:00Z',
    now: NOW
  });
  t.deepEqual(times(read), [at('02')]);
  t.deepEqual(
    read.reached,
    {month: '2026-12', lines: 2},
    'a broken line is passed, not read again'
  );
  t.deepEqual([asked.length, asked[0], asked.at(-1)], [12, '2026-01', '2026-12'], 'a year at most');
  const failing = stored({'2026-12': 500});
  const e = await t.rejects(
    newRuns(failing.api, 'p', 'github', {shown: null, from: null, now: NOW})
  );
  t.matchString(e.message, /500/);
});

test('mergeEvents: one line a thread and kind, its movement added up', t => {
  const comments = (delta, author) => ({
    kind: 'pr.comments',
    number: 7,
    title: 'A fix',
    delta,
    lastComment: {author}
  });
  t.deepEqual(
    mergeEvents([
      {kind: 'pr.new', number: 7, title: 'A fix'},
      comments(2, 'ann'),
      {kind: 'stars.count', from: 10, to: 12, delta: 2},
      {kind: 'pr.state', number: 8, from: 'open', to: 'closed'},
      {kind: 'fork.new', login: 'ann'},
      {kind: 'fork.new', login: 'bob'},
      comments(1, 'bob'),
      {kind: 'pr.state', number: 8, from: 'closed', to: 'open'},
      {kind: 'stars.count', from: 12, to: 13, delta: 1}
    ]),
    [
      {kind: 'pr.new', number: 7, title: 'A fix'},
      comments(3, 'bob'),
      {kind: 'stars.count', from: 10, to: 13, delta: 3},
      {kind: 'fork.new', login: 'ann'},
      {kind: 'fork.new', login: 'bob'}
    ],
    'a state that came back is no movement'
  );
});

test('what a machine showed is kept a project, a forge, and an account, for a year', t => {
  const home = scratch();
  const env = {XDG_STATE_HOME: home};
  const conn = {base: 'https://api.example', key: 'k1'};
  const other = {base: 'https://api.example', key: 'k2'};
  const shown = {month: '2026-12', lines: 3, own: at('03'), at: at('03')};
  try {
    t.equal(shownRuns(conn, 'p', 'github', env), null);
    keepShown(conn, 'p', 'github', shown, env);
    t.deepEqual(shownRuns(conn, 'p', 'github', env), shown);
    t.equal(shownRuns(conn, 'p', 'gitlab', env), null);
    t.equal(shownRuns(conn, 'q', 'github', env), null);
    t.equal(shownRuns(other, 'p', 'github', env), null);

    const dir = join(home, 'program-clerk', 'shown-runs');
    const [file] = readdirSync(dir);
    const old = new Date(Date.now() - 366 * 864e5);
    utimesSync(join(dir, file), old, old);
    keepShown(conn, 'q', 'github', shown, env);
    t.notOk(existsSync(join(dir, file)));
  } finally {
    removeAll(home);
  }
});
