// What the stages in Codex's terminal interface share: Codex with the plugin under test, a made-up key, and
// a trusted checkout, on a stand-in model, so with no sign-in and at no cost.

import {readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {fakeServer} from '../fake-server.mjs';
import {CODEX, TRUST, freshHome, getCodex, install} from './codex-home.mjs';
import {makeSandbox, pluginTree, pointMcpAt, run, saveKey} from './setup.mjs';
import {standInModel} from './stand-in-model.mjs';

// ── its calls ───────────────────────────────────────────────────────────

export const shell = (cmd, more = {}) => ({
  type: 'custom_tool_call',
  status: 'completed',
  name: 'exec',
  input: `const r = await tools.exec_command(${JSON.stringify({cmd, yield_time_ms: 60_000, ...more})});\ntext(JSON.stringify({out: r.output, exit: r.exit_code}));`
});

export const agent = (message, task_name = 'helper') => ({
  type: 'function_call',
  namespace: 'collaboration',
  name: 'spawn_agent',
  arguments: JSON.stringify({task_name, message, fork_turns: 'none'})
});

export const added = (path, text) => ({
  type: 'custom_tool_call',
  status: 'completed',
  name: 'exec',
  input: `text(JSON.stringify({out: await tools.apply_patch(${JSON.stringify(`*** Begin Patch\n*** Add File: ${path}\n+${text}\n*** End Patch`)}), exit: 0}));`
});

export const accountTool = name => ({
  type: 'custom_tool_call',
  status: 'completed',
  name: 'exec',
  input: `text(JSON.stringify({out: JSON.stringify(await tools.mcp__program_clerk__${name}({})), exit: 0}));`
});

// The call's own `{out, exit}`, out of the text Codex wraps it in.
export const resultIn = output => {
  for (const part of Array.isArray(output) ? output : [{text: output}]) {
    const text = part?.text ?? '';
    if (text.startsWith('{"out":')) return JSON.parse(text);
  }
  return {out: JSON.stringify(output), exit: null};
};

/**
 * `config`: lines of the person's own at the top of Codex's configuration. `mcpUrl`: a stand-in for the
 * account's tools, which no session has without it.
 */
export const codexStage = async (project, routes, {config = '', mcpUrl} = {}) => {
  getCodex();
  const tree = pluginTree(process.env.REF);
  const api = await fakeServer(routes);
  pointMcpAt(tree, mcpUrl ?? `${api.base}/mcp`);
  saveKey('fake-key');
  const cwd = makeSandbox(project);
  // The first call of a session can come before Codex has its tools ready.
  const model = await standInModel({isNoAnswer: text => text.includes('is not a function')});
  const home = freshHome('stage');
  install(home, tree, 'program-clerk@program-clerk');
  const plugins = readFileSync(join(home, 'config.toml'), 'utf8');
  writeFileSync(
    join(home, 'config.toml'),
    `model = "gpt-6-sol"
model_provider = "stub"
${config}
${plugins}
[model_providers.stub]
name = "stub"
base_url = "${model.base}"
wire_api = "responses"
env_key = "STUB_KEY"
[projects."${cwd}"]
trust_level = "trusted"
`
  );
  const env = {
    CODEX_HOME: home,
    STUB_KEY: 'x',
    PROGRAM_CLERK_URL: api.base,
    TERM: 'xterm-256color'
  };
  let failed = 0;

  return {
    home,
    cwd,
    env,
    api,
    model,
    scripts: dirname(
      run('find', [join(home, 'plugins'), '-path', '*/scripts/queue.mjs']).split(/\r?\n/)[0]
    ),
    check: (ok, what, seen = '') => {
      if (!ok) ++failed;
      console.log(`  ${ok ? 'ok' : 'NOT OK'}: ${what}${ok || !seen ? '' : `\n${seen}`}`);
    },
    open: async tui => {
      tui.start([CODEX, ...TRUST], {cwd, env});
      await sleep(6000);
      tui.press('Escape');
      await sleep(500);
    },
    finish: async () => {
      model.close();
      await api.close();
      console.log(failed ? `\n${failed} checks failed` : '\nevery check passed');
      process.exit(failed ? 1 : 0);
    }
  };
};
