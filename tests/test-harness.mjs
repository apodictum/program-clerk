// The harness layer: which adapter a hooks file names, Claude Code's shapes, and a name no adapter
// has, which leaves a hook doing nothing.

import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'tape-six';
import {harnessOf} from '../plugins/program-clerk/scripts/lib/harness.mjs';
import {fakeServer, hookEnv, makeRepo, removeAll, runHook, scratch} from './helpers.mjs';

test('the hooks file names the adapter, and none is Claude Code', t => {
  t.equal(harnessOf([])?.name, 'claude-code');
  t.equal(harnessOf(['--harness=claude-code'])?.name, 'claude-code');
  t.equal(harnessOf(['--other=1', '--harness=claude-code'])?.name, 'claude-code');
  t.equal(harnessOf(['--harness=nope']), null, 'a name no adapter has');
  t.equal(harnessOf(['--harness=']), null, 'an empty name too');
});

test("Claude Code's payload gains the edit's targets, and nothing else changes", t => {
  const claude = harnessOf([]);
  const raw = {session_id: 's', cwd: '/w', tool_name: 'Edit', tool_input: {file_path: '/w/a.md'}};
  t.deepEqual(claude.payload(raw), {...raw, edit_targets: ['/w/a.md']});
  t.deepEqual(claude.payload({tool_input: {notebook_path: '/w/n.ipynb'}}).edit_targets, [
    '/w/n.ipynb'
  ]);
  t.deepEqual(claude.payload({tool_input: {file_path: ''}}).edit_targets, [], 'an empty path');
  t.deepEqual(claude.payload({tool_input: {file_path: 7}}).edit_targets, [], 'a path not text');
  t.deepEqual(claude.payload({}).edit_targets, [], 'no tool input');
});

test("Claude Code's answers: plain text at a session's start, JSON after, exit 2 to refuse", t => {
  const claude = harnessOf([]);
  t.equal(claude.context('SessionStart', '[pc] a line\n'), '[pc] a line\n');
  t.deepEqual(JSON.parse(claude.context('PostToolUse', 'news')), {
    hookSpecificOutput: {hookEventName: 'PostToolUse', additionalContext: 'news'}
  });
  const before = process.env.CLAUDE_CODE_ENTRYPOINT;
  try {
    const display = {plain: 'plain', styled: '\u001b[1mstyled\u001b[0m'};
    process.env.CLAUDE_CODE_ENTRYPOINT = 'cli';
    t.equal(
      JSON.parse(claude.context('UserPromptSubmit', 'ctx', display)).systemMessage,
      display.styled,
      'a terminal draws the styled text'
    );
    process.env.CLAUDE_CODE_ENTRYPOINT = 'sdk-ts';
    t.equal(
      JSON.parse(claude.context('UserPromptSubmit', 'ctx', display)).systemMessage,
      'plain',
      'anything else gets the plain text'
    );
  } finally {
    if (before === undefined) delete process.env.CLAUDE_CODE_ENTRYPOINT;
    else process.env.CLAUDE_CODE_ENTRYPOINT = before;
  }
  t.deepEqual(claude.deny('blocked'), {stdout: '', stderr: 'blocked', exitCode: 2});
});

test('a hook told a harness no adapter has does nothing and exits 0', async t => {
  const home = scratch();
  const main = makeRepo(join(home, 'main-name'));
  const server = await fakeServer({
    'GET /projects/main-name/rules': {body: {text: '[pc] the rules'}}
  });
  const env = hookEnv(home, server.base);
  try {
    let r = await runHook('rules.mjs', {cwd: main}, env, ['--harness=nope']);
    t.deepEqual([r.code, r.stdout, r.stderr], [0, '', '']);
    t.equal(server.requests.length, 0, 'no call made');
    r = await runHook('rules.mjs', {cwd: main}, env, ['--harness=claude-code']);
    t.equal(r.stdout, '[pc] the rules\n', 'the named default answers as no flag does');
  } finally {
    await server.close();
    removeAll(home);
  }
});

const PLUGIN = fileURLToPath(new URL('../plugins/program-clerk/', import.meta.url));

// Codex and Copilot read the default hooks/hooks.json, and would run Claude Code's hooks wrongly.
test("Claude Code's hooks are at the path its manifest names, and nothing is at the default", t => {
  const manifest = JSON.parse(readFileSync(join(PLUGIN, '.claude-plugin/plugin.json'), 'utf8'));
  t.equal(manifest.hooks, './hooks/claude.json');
  t.notOk(existsSync(join(PLUGIN, 'hooks/hooks.json')), 'the default path is empty');
  const {hooks} = JSON.parse(readFileSync(join(PLUGIN, 'hooks/claude.json'), 'utf8'));
  const commands = Object.values(hooks).flatMap(groups => groups.flatMap(group => group.hooks));
  t.ok(commands.length > 0, 'hooks to run');
  for (const hook of commands) {
    t.deepEqual([hook.type, hook.command], ['command', 'node'], 'exec form');
    t.matchString(hook.args[0], /^\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/hooks\/[a-z-]+\.mjs$/);
    t.ok(hook.timeout > 0, 'an explicit timeout');
  }
});
