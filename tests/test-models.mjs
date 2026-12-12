import test from 'tape-six';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {remoteOf} from '../plugins/program-clerk/scripts/lib/checkout.mjs';
import {fakeServer, hookEnv, makeRepo, removeAll, runHook, scratch} from './helpers.mjs';
import {
  familyOf,
  modelName,
  modelsOf,
  reviewDue
} from '../plugins/program-clerk/scripts/lib/models.mjs';

test("a model's name drops its context suffix and its date stamp", t => {
  t.equal(modelName('claude-opus-5-5[1m]'), 'claude-opus-5-5');
  t.equal(modelName('claude-haiku-4-5-20251001'), 'claude-haiku-4-5');
  t.equal(modelName(' Claude-Opus-5 '), 'claude-opus-5');
});

test('a family and its version, from a name of the form claude-<family>-<major>-<minor>', t => {
  t.deepEqual(familyOf('claude-opus-5-5'), {family: 'opus', version: [5, 5]});
  t.deepEqual(familyOf('claude-opus-5'), {family: 'opus', version: [5, 0]});
  t.equal(familyOf('gpt-5'), null, 'another form names no family');
  t.equal(familyOf('claude-3-5-sonnet'), null, 'nor the older form');
});

test('a review is due for a model newer than every version of its family on record', t => {
  t.ok(reviewDue('claude-opus-6-0', ['claude-opus-5-5']), 'a newer Opus');
  t.notOk(reviewDue('claude-opus-6-0', []), "a project's first model");
  t.notOk(reviewDue('claude-sonnet-5-5', ['claude-opus-5-5']), "a family's first model");
  t.notOk(reviewDue('claude-opus-5', ['claude-opus-5-5']), 'an older one, as a resume restores');
  t.notOk(reviewDue('claude-opus-6-0', ['claude-opus-5-5', 'claude-opus-6-1']), 'not the newest');
  t.notOk(reviewDue('claude-opus-5-5', ['claude-opus-5-5']), 'one on record');
  t.notOk(reviewDue('gpt-5', ['gpt-4']), 'a name of another form');
});

test("a record's models, a line that does not parse skipped", t => {
  const text =
    '{"model":"claude-opus-5-5","at":"x"}\r\nnot json\n\n{"model":"claude-sonnet-5-5"}\n';
  t.deepEqual(modelsOf(text), ['claude-opus-5-5', 'claude-sonnet-5-5']);
});

test("the hook records a project's models and files a review for a newer version", async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  let stored = '';
  const filed = [];
  let rules = {status: 404, body: {code: 'notFound'}};
  const server = await fakeServer({
    'GET /projects/repo/rules': () => rules,
    'GET /data/projects/repo/data/models.jsonl': () =>
      stored ? {body: stored} : {status: 404, body: {code: 'notFound'}},
    'POST /data/projects/repo/data/models.jsonl': ({body}) => {
      stored += body;
      return {body: {}};
    },
    'POST /resolve': {body: {items: [{filePath: 'projects/repo/queue/_about.md'}]}},
    'POST /notes/query': {body: {items: [], total: 0}},
    'PUT /notes/projects/repo/queue/*': ({json}) => {
      filed.push(json);
      return {body: {}};
    }
  });
  const env = hookEnv(home, server.base);
  const start = (model, extra = {}) =>
    runHook('model-seen.mjs', {session_id: 'aaaa1111beef', cwd: repo, model, ...extra}, env);
  const writes = () => server.requests.filter(q => q.method !== 'GET').length;

  await start('claude-opus-5-5');
  t.equal(writes(), 0, 'a repository the account has no project for stays out of it');
  server.projects.set(remoteOf(repo), 'repo');

  let r = await start('claude-opus-5-5[1m]');
  t.deepEqual([r.code, r.stdout], [0, ''], 'silent');
  t.deepEqual(modelsOf(stored), ['claude-opus-5-5'], "a project's first model is recorded");
  t.equal(filed.length, 0, 'and files nothing');

  const before = writes();
  await start('claude-opus-5-5');
  t.equal(writes(), before, 'a model on record writes nothing');

  await start('claude-sonnet-5-5');
  t.deepEqual(modelsOf(stored), ['claude-opus-5-5', 'claude-sonnet-5-5']);
  t.equal(filed.length, 0, "a family's first model files nothing");

  await start('claude-sonnet-6-0');
  t.equal(filed.length, 0, 'a project with no rules gets no review');
  t.equal(modelsOf(stored).at(-1), 'claude-sonnet-6-0', 'and its newer model is recorded');

  rules = {status: 503, body: {code: 'unavailable'}};
  await start('claude-opus-6-0');
  t.equal(filed.length, 0, 'rules it cannot read file nothing');
  t.notOk(modelsOf(stored).includes('claude-opus-6-0'), 'and record nothing, for the next start');

  rules = {body: {rules: 2, text: '[pc] the rules'}};
  await start('claude-opus-6-0');
  t.equal(filed.length, 1, 'a newer Opus files one review');
  t.equal(filed[0].frontmatter.title, "Review repo's rules for claude-opus-6-0");
  t.equal(filed[0].frontmatter.section, 'inbox');
  t.matchString(filed[0].body, /projects\/repo\/feedback\.md/);
  t.matchString(filed[0].body, /claude-opus-5-5/, 'naming the versions it ran before');
  t.matchString(
    filed[0].body,
    /propose its rewording or its retirement with `propose_rule`/,
    "a rule changes or retires by the person's acceptance, never by an agent's edit"
  );
  t.equal(modelsOf(stored).at(-1), 'claude-opus-6-0', 'and records it');

  const quiet = server.requests.length;
  await start('claude-opus-7-0', {agent_id: 'sub-1'});
  await start(undefined);
  t.equal(
    server.requests.length,
    quiet,
    "a sub-agent's session, or one with no model, asks nothing"
  );
  await server.close();
  removeAll(home);
});

test("Claude Code runs the hook at a session's start, in the background", t => {
  const hooks = JSON.parse(
    readFileSync(new URL('../plugins/program-clerk/hooks/claude.json', import.meta.url), 'utf8')
  ).hooks.SessionStart.flatMap(group => group.hooks);
  const hook = hooks.find(h => h.args?.[0]?.endsWith('/scripts/hooks/model-seen.mjs'));
  t.deepEqual([hook?.command, hook?.async, hook?.timeout], ['node', true, 5]);
});
