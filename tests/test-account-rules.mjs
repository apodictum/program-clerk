// The rules above the project, the team's and the person's own: where each harness's session gets
// them, in full or short.

import {existsSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'tape-six';
import {FULL_RULES_MAX, rulesFileOf} from '../plugins/program-clerk/scripts/lib/account-rules.mjs';
import {rulesGiven} from '../plugins/program-clerk/scripts/lib/lease.mjs';
import {digestRun} from '../plugins/program-clerk/scripts/lib/digest-run.mjs';
import {projectState} from './containers/stand-in.mjs';
import {DEAD, fakeServer, hookEnv, removeAll, runHook, runScript, scratch} from './helpers.mjs';

const SESSION = 'aaaa1111-0000-4000-8000-000000000000';
const MINE = '_rules/people/p1.md';
const SHORT = "[pc] Ann's rules, 1: each a heading and its first paragraph:\n- Run lint: Run it.";
const RULE = '## Run lint\n\nRun it before you stop.\n\n**Why:** it is cheap.';
const noteOf = body => `---\ntitle: Ann\nstatus: active\n---\n${body}\n`;

const routesOf = (body = RULE) => ({
  'GET /rules/me': {body: {path: MINE, rules: 1, shortened: 1, omitted: 0, text: SHORT}},
  [`GET /notes/${MINE}`]: {body: noteOf(body)},
  'GET /rules/team': {status: 404, body: {code: 'notFound', details: {path: '_rules/team.md'}}}
});

const start = (env, whose, harness) =>
  runHook('account-rules.mjs', {session_id: SESSION, cwd: ''}, env, [
    `--whose=${whose}`,
    `--harness=${harness}`
  ]);

test("Claude Code gets the rules in full, as a file of the plugin's own in its rules folder", async t => {
  const home = scratch();
  const server = await fakeServer(routesOf());
  try {
    const env = hookEnv(home, server.base);
    const file = rulesFileOf('me', env);
    t.equal(file, join(home, 'claude', 'rules', 'program-clerk', 'me.md'));

    let r = await start(env, 'me', 'claude-code');
    t.equal(r.code, 0);
    const text = readFileSync(file, 'utf8');
    t.ok(text.includes(RULE), 'the whole rule, its why too');
    t.notOk(text.includes('status: active'), "and none of the note's frontmatter");
    t.ok(text.includes(MINE), 'and the note a change goes to');
    t.equal(r.stdout, `${SHORT}\n`, 'a file just written: short too, for a version that read none');
    t.ok(rulesGiven(SESSION, env, 'me'), 'the session has them');
    t.notOk(rulesGiven(SESSION, env), "which says nothing of the project's");

    r = await start(env, 'me', 'claude-code');
    t.equal(r.stdout, '', 'a file already there is loaded, so nothing is paid twice');
    t.equal(readFileSync(file, 'utf8'), text);

    r = await start(env, 'team', 'claude-code');
    t.equal(r.stdout, '', 'a team with no rules');
    t.notOk(existsSync(rulesFileOf('team', env)));
  } finally {
    await server.close();
    removeAll(home);
  }
});

test('the file follows its note: changed, gone, or out of reach', async t => {
  const home = scratch();
  const env = hookEnv(home, null);
  const file = rulesFileOf('me', env);
  const on = async (routes, extra = {}) => {
    const server = await fakeServer(routes);
    try {
      return await start({...hookEnv(home, server.base), ...extra}, 'me', 'claude-code');
    } finally {
      await server.close();
    }
  };
  try {
    await on(routesOf());
    const changed = await on(routesOf('## Run lint\n\nRun it twice.'));
    t.ok(readFileSync(file, 'utf8').includes('Run it twice.'));
    t.equal(changed.stdout, `${SHORT}\n`);

    const kept = readFileSync(file, 'utf8');
    const down = await start(hookEnv(home, DEAD), 'me', 'claude-code');
    t.equal(down.stdout, '', 'an unreachable server says nothing');
    t.equal(readFileSync(file, 'utf8'), kept, 'and the last record stays');

    const unread = await on({...routesOf(), [`GET /notes/${MINE}`]: {status: 500, body: {}}});
    t.equal(unread.stdout, `${SHORT}\n`, 'a note that could not be read: the short form');
    t.equal(readFileSync(file, 'utf8'), kept);

    await on({'GET /rules/me': {status: 404, body: {code: 'notFound'}}});
    t.notOk(existsSync(file), 'no note, no file');

    const long = await on(routesOf(`## Long\n\n${'word '.repeat(FULL_RULES_MAX / 5)}`));
    t.equal(long.stdout, `${SHORT}\n`);
    t.ok(
      readFileSync(file, 'utf8').includes(SHORT),
      'past the bound, the file holds the short form'
    );
    t.ok(readFileSync(file, 'utf8').length < 2000);

    rmSync(join(home, 'claude'), {recursive: true});
    writeFileSync(join(home, 'claude'), 'not a folder');
    const unwritable = await on(routesOf());
    t.equal(unwritable.stdout, `${SHORT}\n`, 'a folder that takes no file: the short form');
  } finally {
    removeAll(home);
  }
});

test('Codex gets the rules in full in its start context, and every other harness short', async t => {
  const home = scratch();
  const server = await fakeServer(routesOf());
  try {
    const env = hookEnv(home, server.base);
    let r = await start(env, 'me', 'codex');
    const given = JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
    t.ok(given.startsWith('[pc] '), 'a line a session reads starts with [pc]');
    t.ok(given.includes(RULE));
    for (const [harness, textOf] of [
      ['opencode', out => out],
      ['devin', out => JSON.parse(out).hookSpecificOutput.additionalContext],
      ['copilot', out => JSON.parse(out).additionalContext],
      ['agent-plugins', out => JSON.parse(out).additional_context]
    ]) {
      r = await start(env, 'me', harness);
      t.equal(textOf(r.stdout).trimEnd(), SHORT, harness);
    }
    t.notOk(existsSync(rulesFileOf('me', env)), "only Claude Code's session writes the file");
  } finally {
    await server.close();
    removeAll(home);
  }
});

test("/pickup gives the rules above the project where the session's start gave its model none", async t => {
  const home = scratch();
  const cwd = join(home, 'p');
  mkdirSync(cwd);
  const server = await fakeServer({
    ...routesOf(),
    'GET /rules/team': {body: {path: '_rules/team.md', text: '[pc] the team rules\n- Be kind.'}},
    'POST /system/resume-project': {body: projectState('p')}
  });
  try {
    const env = hookEnv(home, server.base, {AGENT_SESSION_ID: SESSION});
    for (const name of [
      'CLAUDE_CODE_SESSION_ID',
      'ANTIGRAVITY_CONVERSATION_ID',
      'OPENCODE_SESSION_ID'
    ])
      delete env[name];
    let {digest} = await digestRun({cwd, env, outageMs: 0});
    t.ok(digest.includes("## The team's rules\n[pc] the team rules\n- Be kind."));
    t.ok(digest.includes(`## The person's rules\n${SHORT}`));
    await start(env, 'me', 'opencode');
    await start(env, 'team', 'opencode');
    ({digest} = await digestRun({cwd, env, outageMs: 0}));
    t.notOk(digest.includes("## The team's rules"), 'given at the start');
    t.notOk(digest.includes("## The person's rules"));
  } finally {
    await server.close();
    removeAll(home);
  }
});

test("every harness whose start reaches its model runs both hooks, before the project's rules", t => {
  const root = new URL('../', import.meta.url);
  const files = [
    'plugins/program-clerk/hooks/claude.json',
    'plugins/program-clerk/hooks/codex.json',
    'plugins/program-clerk/hooks.json',
    'devin/program-clerk/hooks.json',
    'agent-plugins/program-clerk/hooks.json',
    'agent-plugins/program-clerk/com.github.copilot/hooks/hooks.json'
  ];
  const runs = file =>
    [
      ...readFileSync(new URL(file, root), 'utf8').matchAll(
        /\/((?:account-)?rules)\.mjs(?:\\"|")?,?\s*"?(?:--whose=(team|me))?/g
      )
    ].map(([, name, whose]) => [name, whose].filter(Boolean).join(' '));
  for (const file of files)
    t.deepEqual(runs(file), ['account-rules team', 'account-rules me', 'rules'], file);
  t.deepEqual(runs('hooks/hooks.json'), ['rules'], "Goose's person has `/pickup` give them");
});

test('removing the key removes the rules its sessions read', async t => {
  const home = scratch();
  try {
    const env = hookEnv(home, null);
    mkdirSync(join(home, 'state', 'program-clerk'), {recursive: true});
    writeFileSync(join(home, 'state', 'program-clerk', 'key'), 'fake\n');
    for (const whose of ['team', 'me']) {
      mkdirSync(join(home, 'claude', 'rules', 'program-clerk'), {recursive: true});
      writeFileSync(rulesFileOf(whose, env), 'rules');
    }
    writeFileSync(join(home, 'claude', 'rules', 'mine.md'), "the person's own file");
    const r = await runScript('key.mjs', ['remove'], {cwd: home, env});
    t.equal(r.code, 0);
    t.notOk(existsSync(join(home, 'claude', 'rules', 'program-clerk')));
    t.ok(existsSync(join(home, 'claude', 'rules', 'mine.md')), "never a file of the person's");
  } finally {
    removeAll(home);
  }
});

test('the README gives the bound the hook holds a note to', t => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const [, bound] = /A note longer than\s+([\d,]+) characters/.exec(readme) ?? [];
  t.equal(Number(bound?.replaceAll(',', '')), FULL_RULES_MAX);
});
