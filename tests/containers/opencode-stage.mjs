// What the stages in OpenCode's terminal interface share: one of its two versions with the plugin under test
// and a made-up key, at its default permissions, on a stand-in model or a real one, with each question it
// puts counted.

import {mkdirSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {readText} from '../../plugins/program-clerk/scripts/lib/common.mjs';
import {fakeServer} from '../fake-server.mjs';
import {
  gitSpecOf,
  installPluginPackage,
  makeSandbox,
  pluginTree,
  pointMcpAt,
  run,
  saveKey
} from './setup.mjs';
import {mcpStandIn} from './stand-in.mjs';
import {plainOf, standInModel} from './stand-in-model.mjs';
import {terminal} from './terminal.mjs';

export const FIRST = process.env.OPENCODE_MAJOR === '1';
export const BIN = '/opencode/opencode';
const CAP_MS = 60_000;
const LOAD_MS = 180_000;
const TRACE = '/tmp/glue.log';
export const ASKED = /Permission required|Allow once/;

// ── the tools, by each version's names ──────────────────────────────────

const call = (name, args) => ({type: 'function_call', name, arguments: JSON.stringify(args)});
export const shell = (command, more) =>
  FIRST
    ? call('bash', {command, description: 'Stage step', ...more})
    : call('shell', {command, ...more});
export const reads = path => call('read', FIRST ? {filePath: path} : {path});
export const writes = (path, content) =>
  call('write', FIRST ? {filePath: path, content} : {path, content});
/** Starts the plugin's agent `name`, or in version 1 goes on with one, by the `task_id` in `more`. */
export const helper = (name, prompt, more = {}) => {
  const args = {description: 'Stage helper', prompt, ...more};
  const agent = `program-clerk:${name}`;
  return FIRST ? call('task', {...args, subagent_type: agent}) : call('subagent', {...args, agent});
};

/**
 * `own`: the person's own settings of agents, by their names. `real`: a model of a provider's,
 * `{model, key}`, in place of the stand-in. `hasKey`: whether the machine has the plugin's key at first.
 * `fromGit`: the plugin comes from a Git spec, as people install it, in place of its folder. `commands`: the
 * person's own, `{template, description}` by name.
 */
export const opencodeStage = async (
  project,
  routes,
  {own = {}, real, hasKey = true, fromGit = false, commands = {}} = {}
) => {
  console.log('\n== opencode', run(BIN, ['--version']));
  const tree = pluginTree(process.env.REF);
  const plugin = join(tree, 'plugins', 'program-clerk');
  // Version 1 waits for a server it can't reach.
  // Version 2's address names no tool.
  const mcp = await mcpStandIn('fake-key', {
    served: true,
    tools: FIRST ? [] : ['split', 'write_file']
  });
  pointMcpAt(tree, mcp.url);
  const spec = fromGit ? gitSpecOf(tree) : tree;
  if (hasKey) saveKey('fake-key');
  const cwd = makeSandbox(project);
  const api = await fakeServer(routes);
  const model = await standInModel();
  const config = join(homedir(), '.config', 'opencode');
  mkdirSync(config, {recursive: true});
  if (FIRST) installPluginPackage(config, BIN);
  const named = real?.model ?? 'openai/stand-in';
  const [provider, ...rest] = named.split('/');
  const options = real ? {apiKey: real.key} : {apiKey: 'made-up', baseURL: model.base};
  const models = real
    ? {[rest.join('/')]: {}}
    : {'stand-in': {name: 'Stand-in'}, 'stand-in-reader': {name: 'For readers'}};
  writeFileSync(
    join(config, FIRST ? 'opencode.json' : 'opencode.jsonc'),
    JSON.stringify(
      FIRST
        ? {
            model: named,
            small_model: named,
            plugin: [spec],
            agent: own,
            command: commands,
            provider: {[provider]: {options, models}}
          }
        : {
            model: named,
            plugins: [spec],
            agents: own,
            commands,
            // A key in place of the sign-in, which needs a person in a browser; none for a real model,
            // since each of these tools answers one meaningless sentence.
            ...(real
              ? {}
              : {
                  mcp: {
                    servers: {
                      'program-clerk': {
                        type: 'remote',
                        url: mcp.url,
                        headers: {authorization: 'Bearer fake-key'},
                        oauth: false
                      }
                    }
                  }
                }),
            providers: {[provider]: {settings: options, models}}
          }
    ),
    {mode: 0o600}
  );
  const env = {
    PROGRAM_CLERK_URL: api.base,
    TERM: 'xterm-256color',
    LANG: 'C.UTF-8',
    OPENCODE_DISABLE_AUTOUPDATE: '1',
    ...(real ? {} : {OPENCODE_DISABLE_MODELS_FETCH: '1'}),
    PROGRAM_CLERK_OPENCODE_LOG: TRACE
  };
  const tui = terminal();
  let failed = 0;

  return {
    plugin,
    cwd,
    env,
    model,
    api,
    mcp,
    tui,
    scriptAt: name => `node "${join(plugin, 'scripts', `${name}.mjs`)}"`,
    check: (ok, what, seen = '') => {
      if (!ok) ++failed;
      console.log(`  ${ok ? 'ok' : 'NOT OK'}: ${what}${ok || !seen ? '' : `\n${seen}`}`);
    },
    /** The glue's record so far, a row an event. */
    traced: () =>
      readText(TRACE)
        .split(/\r?\n/)
        .filter(Boolean)
        .map(line => JSON.parse(line)),
    open: async (args = []) => {
      // An earlier window's line stays in the file. Version 2's service outlives a window, and says it once.
      const loads = () => readText(TRACE).match(/"what":"(?:server|setup)"/g)?.length ?? 0;
      const before = FIRST ? loads() : 0;
      tui.start([BIN, ...args], {cwd, env});
      const started = Date.now();
      while (loads() <= before && Date.now() - started < LOAD_MS) await sleep(500);
      await sleep(15_000);
    },
    /** Runs a step in the terminal, allows what it asks, and says how often it asked. */
    go: async (step, {until = [step], cap = CAP_MS, typed = `go ${step}`} = {}) => {
      for (const end of until) model.outputs.delete(end);
      await tui.enter(typed);
      const started = Date.now();
      let questions = 0;
      while (!until.every(end => model.outputs.has(end)) && Date.now() - started < cap) {
        await sleep(300);
        const screen = tui.screen();
        if (!ASKED.test(screen)) continue;
        ++questions;
        console.log(screen.split(/\r?\n/).slice(-14).join('\n').replace(/^/gm, '    '));
        tui.press('Enter');
        await sleep(1500);
      }
      await sleep(2000);
      return {questions, out: plainOf(model.outputs.get(until.at(-1))), seen: tui.screen()};
    },
    finish: async () => {
      tui.stop();
      model.close();
      mcp.close();
      await api.close();
      console.log(failed ? `\n${failed} checks failed` : '\nevery check passed');
      process.exit(failed ? 1 : 0);
    }
  };
};
