// What the stages in grok's terminal share: the plugin that Claude Code installed, a made-up key, and a
// stand-in model that grok's config names, so with no sign-in and at no cost.

import {execFileSync} from 'node:child_process';
import {mkdirSync, readdirSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {fakeServer} from '../fake-server.mjs';
import {installPlugin, makeSandbox, run, saveKey} from './setup.mjs';
import {mcpStandIn} from './stand-in.mjs';
import {plainOf, standInModel} from './stand-in-model.mjs';

export const GROK = join(homedir(), '.local', 'bin', 'grok');
const INSTALL =
  'curl -fsSL --connect-timeout 20 --speed-limit 1024 --speed-time 30 --retry 3 https://x.ai/cli/unified/install.sh | bash';
const CAP_MS = 60_000;
// grok's own questions, about a command and about a tool of the account's: each opens on its yes.
const ASKED = /Yes, proceed|\(●\) Yes/;

// ── the tools ───────────────────────────────────────────────────────────

const call = (name, args) => ({type: 'function_call', name, arguments: JSON.stringify(args)});
export const shell = (command, more) =>
  call('Shell', {command, description: 'run it', block_until_ms: 30_000, ...more});
export const reads = path => call('Read', {path});
export const writes = (path, contents) => call('Write', {path, contents});
export const accountTool = (toolName, args) =>
  call('CallMcpTool', {server: 'program-clerk-bridge', toolName, arguments: args});
export const helper = (prompt, {type = 'generalPurpose', ...more} = {}) =>
  call('Task', {description: 'helper', prompt, subagent_type: type, ...more});

/** `models`: more names for the stand-in, and `config` lines of the person's own in config.toml. */
export const grokStage = async (project, routes, {models = [], config = []} = {}) => {
  installPlugin(process.env.REF);
  saveKey('fake-key');
  execFileSync('bash', ['-c', INSTALL], {
    stdio: ['ignore', 'ignore', 'inherit'],
    timeout: 900_000
  });
  console.log('grok:', run(GROK, ['--version']));
  const model = await standInModel();
  const mcp = await mcpStandIn('fake-key', {served: true});
  const cache = join(homedir(), '.claude', 'plugins', 'cache', 'program-clerk', 'program-clerk');
  const plugin = join(cache, readdirSync(cache)[0]);
  const entryOf = name => [
    `[model.${name}]`,
    `model = "${name}"`,
    `base_url = "${model.base}"`,
    'api_key = "made-up"',
    'api_backend = "responses"',
    'context_window = 200000'
  ];
  const bridge = ['mcp-bridge.mjs', '--harness=grok', '--toolset', mcp.url];
  mkdirSync(join(homedir(), '.grok'), {recursive: true});
  writeFileSync(
    join(homedir(), '.grok', 'config.toml'),
    [
      ...['[models]', 'default = "stub"', ...['stub', ...models].flatMap(entryOf)],
      ...['[mcp_servers.program-clerk-bridge]', 'command = "node"'],
      `args = ${JSON.stringify([join(plugin, 'scripts', bridge[0]), ...bridge.slice(1)])}`,
      ...[...config, '']
    ].join('\n')
  );
  const api = await fakeServer(routes);
  const cwd = makeSandbox(project);
  const env = {PROGRAM_CLERK_URL: api.base, TERM: 'xterm-256color', LANG: 'C.UTF-8'};
  let failed = 0;
  const check = (ok, what, seen = '') => {
    if (!ok) ++failed;
    console.log(`  ${ok ? 'ok' : 'NOT OK'}: ${what}${ok || !seen ? '' : `\n${seen}`}`);
  };

  return {
    plugin,
    cwd,
    env,
    model,
    mcp,
    api,
    check,
    scriptAt: name => `node "${join(plugin, 'scripts', `${name}.mjs`)}"`,
    open: async (tui, flags = []) => {
      tui.start([GROK, '--no-auto-update', '--trust', ...flags], {cwd, env});
      await sleep(12_000);
      const [refused = ''] = /^.*hooks loaded with.*$/im.exec(tui.screen()) ?? [];
      check(!refused, 'grok takes each hook as it is written', refused);
    },
    /** Runs a step in the terminal, and says how often grok asked the person, who said yes each time. */
    go: async (tui, step, {typed = `go ${step}`, cap = CAP_MS} = {}) => {
      model.outputs.delete(step);
      await tui.enter(typed);
      const last = Date.now() + cap;
      let asked = 0;
      while (!model.outputs.has(step) && Date.now() < last) {
        await sleep(400);
        if (!ASKED.test(tui.screen())) continue;
        ++asked;
        tui.press('Enter');
        await sleep(1500);
      }
      await sleep(2000);
      return {asked, out: plainOf(model.outputs.get(step)), seen: tui.screen()};
    },
    finish: async () => {
      model.close();
      mcp.close();
      await api.close();
      console.log(failed ? `\n${failed} checks failed` : '\nevery check passed');
      process.exit(failed ? 1 : 0);
    }
  };
};
