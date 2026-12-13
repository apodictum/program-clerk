import {mkdirSync, realpathSync, utimesSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import test from 'tape-six';
import {transcriptsDirOf} from '../plugins/program-clerk/scripts/lib/common.mjs';
import {digestRun} from '../plugins/program-clerk/scripts/lib/digest-run.mjs';
import {
  markReflectTold,
  reflectNotice
} from '../plugins/program-clerk/scripts/lib/reflect-notice.mjs';
import {saveState} from '../plugins/program-clerk/scripts/lib/reflect-state.mjs';
import {fakeServer, hookEnv, makeRepo, removeAll, scratch} from './helpers.mjs';
import {projectState} from './containers/stand-in.mjs';

const CLAUDE = 'claude-code';
const CURRENT = '6f1e2d3c-4b5a-4968-8776-655443322110';
const DAY = 864e5;
const NOW = Date.now();

const setUp = (harness = CLAUDE) => {
  const home = scratch();
  const top = realpathSync.native(makeRepo(join(home, 'shop'))).replace(/\\/g, '/');
  const env = {
    ...hookEnv(home, null),
    CODEX_HOME: join(home, 'codex'),
    ...(harness === CLAUDE ? {CLAUDE_CODE_SESSION_ID: CURRENT} : {CODEX_SESSION_ID: CURRENT})
  };
  let n = 0;
  const session = (days, {cwd = top, program = false, id = `s${++n}`} = {}) => {
    const file =
      harness === CLAUDE
        ? join(transcriptsDirOf(cwd, env), `${id}.jsonl`)
        : join(
            env.CODEX_HOME,
            'sessions/2026/12/01',
            `rollout-x-01a26d54-0000-7000-8000-00000000000${n}.jsonl`
          );
    const rows =
      harness === CLAUDE
        ? [
            {type: 'mode'},
            {type: 'user', cwd, entrypoint: program ? 'sdk-cli' : 'cli', message: {content: 'hi'}}
          ]
        : [{type: 'session_meta', payload: {id, cwd, source: program ? 'exec' : 'vscode'}}];
    mkdirSync(dirname(file), {recursive: true});
    writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
    const at = new Date(NOW - days * DAY);
    utimesSync(file, at, at);
    return id;
  };
  const notice = (more = {}) =>
    reflectNotice({
      harness: {name: harness},
      tops: [top],
      project: 'shop',
      hasRules: async () => true,
      env,
      now: NOW,
      ...more
    });
  return {home, top, env, session, notice};
};

test('the tool is named once on a machine, where the project has rules and sessions to read', async t => {
  const {home, env, session, notice} = setUp();
  t.equal(await notice(), null, 'no past session');
  session(1);
  session(2, {program: true});
  session(0, {id: CURRENT});
  session(40);
  t.equal(
    await notice(),
    null,
    "one a person typed in, a program's, this one, and one out of reach"
  );
  session(5);
  t.equal(await notice({hasRules: async () => false}), null);
  const {kind, text} = await notice();
  t.equal(kind, 'new');
  t.matchString(text, /`\/pc reflect`.*last 30 days.*only when you type it/);
  t.equal((await notice())?.kind, 'new', 'until it was shown');
  markReflectTold(env);
  t.equal(await notice(), null, 'then never again');
  t.equal(await notice({project: 'other'}), null, 'in any project');
  removeAll(home);
});

test('once a person has run it here, it is named when the oldest of what waits is soon out of reach', async t => {
  const {home, env, session, notice} = setUp();
  const read = session(26);
  session(10);
  const ran = (more = {}) =>
    saveState(
      'claude-code-shop',
      {
        read: {[read]: new Date(NOW - 25 * DAY).toISOString()},
        last: {at: '2026-11-18T10:00:00Z', tokens: 96_400},
        ...more
      },
      env
    );
  ran();
  session(3);
  t.equal(await notice(), null, 'two wait, and none is old');
  session(24);
  const {kind, text} = await notice();
  t.equal(kind, 'due');
  t.matchString(
    text,
    /^3 sessions here wait for `\/pc reflect` since its run on 2026-11-18.*30 days.*96,000 tokens/
  );
  ran({last: {at: '2026-11-18T10:00:00Z', tokens: 0}});
  t.notOk((await notice()).text.includes('tokens'), 'a run whose cost is not known says none');
  t.equal(
    await notice({project: 'other'}),
    null,
    'a project it never ran in, on a machine that knows it'
  );
  removeAll(home);
});

test('in Codex it is named as a person types it there, and in an agent it does not read, never', async t => {
  const {home, session, notice} = setUp('codex');
  session(1);
  session(2, {program: true});
  t.equal(await notice(), null);
  session(3);
  t.matchString((await notice()).text, /`\$program-clerk:pc reflect`/);
  t.equal(await notice({harness: {name: 'goose'}}), null);
  removeAll(home);
});

test('/pickup shows it, and marks it shown', async t => {
  const {home, top, env, session} = setUp();
  session(1);
  session(2);
  const state = projectState('shop', [
    {filePath: 'logs/a.md', dataPath: null, holder: 'h/1', at: '2026-12-01T00:00:00Z', title: 'A'}
  ]);
  const server = await fakeServer({
    'POST /system/resume-project': {body: state},
    'POST /notes/query': {body: {items: [], total: 0}},
    'GET /projects/shop/rules': {body: {text: '[pc] a rule'}}
  });
  Object.assign(env, {PROGRAM_CLERK_URL: server.base, PROGRAM_CLERK_KEY: 'test-key'});
  const gh = async () => ({code: null, out: '', err: 'x', missing: true});
  try {
    const pickup = async project =>
      (await digestRun({cwd: top, project, env, gh, outageMs: 0})).digest;
    const first = await pickup();
    t.matchString(first, /\n## A tool to try\n.*`\/pc reflect`/);
    t.notOk((await pickup()).includes('/pc reflect'), 'once');
  } finally {
    await server.close();
    removeAll(home);
  }
});
