// What the stages on a stand-in model share: one of OpenCode's two versions with the plugin under test and
// a made-up key, at its default permissions, driven in its terminal interface, with each question it puts
// counted.

import {mkdirSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {readText} from '../../plugins/program-clerk/scripts/lib/common.mjs';
import {fakeServer} from '../helpers.mjs';
import {makeSandbox, pluginTree, pointMcpAt, run, saveKey} from './setup.mjs';
import {mcpStandIn} from './stand-in.mjs';
import {standInModel} from './stand-in-model.mjs';
import {terminal} from './terminal.mjs';

export const FIRST = process.env.OPENCODE_MAJOR === '1';
export const BIN = '/opencode/opencode';
const CAP_MS = 60_000;
const LOAD_MS = 180_000;
const TRACE = '/tmp/glue.log';
const ASKED = /Permission required|Allow once/;

// ── the tools, by each version's names ──────────────────────────────────

const call = (name, args) => ({type: 'function_call', name, arguments: JSON.stringify(args)});
export const shell = (command, more) =>
  FIRST
    ? call('bash', {command, description: 'Stage step', ...more})
    : call('shell', {command, ...more});
export const reads = path => call('read', FIRST ? {filePath: path} : {path});
export const writes = (path, content) =>
  call('write', FIRST ? {filePath: path, content} : {path, content});
/** Starts the plugin's agent `name`. */
export const helper = (name, prompt) => {
  const args = {description: 'Stage helper', prompt};
  const agent = `program-clerk:${name}`;
  return FIRST ? call('task', {...args, subagent_type: agent}) : call('subagent', {...args, agent});
};

/** `own`: the person's own settings of agents, by their names. */
export const opencodeStage = async (project, routes, {own = {}} = {}) => {
  console.log('\n== opencode', run(BIN, ['--version']));
  const tree = pluginTree(process.env.REF);
  const plugin = join(tree, 'plugins', 'program-clerk');
  // Version 1 waits for a server it can't reach.
  const mcp = await mcpStandIn('fake-key', {served: true});
  pointMcpAt(tree, mcp.url);
  saveKey('fake-key');
  const cwd = makeSandbox(project);
  const api = await fakeServer(routes);
  const model = await standInModel();
  const config = join(homedir(), '.config', 'opencode');
  mkdirSync(config, {recursive: true});
  const openai = {apiKey: 'made-up', baseURL: model.base};
  const models = {'stand-in': {name: 'Stand-in'}, 'stand-in-reader': {name: 'For readers'}};
  writeFileSync(
    join(config, FIRST ? 'opencode.json' : 'opencode.jsonc'),
    JSON.stringify(
      FIRST
        ? {
            model: 'openai/stand-in',
            small_model: 'openai/stand-in',
            plugin: [tree],
            agent: own,
            provider: {openai: {options: openai, models}}
          }
        : {
            model: 'openai/stand-in',
            plugins: [tree],
            agents: own,
            providers: {openai: {settings: openai, models}}
          }
    )
  );
  const env = {
    PROGRAM_CLERK_URL: api.base,
    TERM: 'xterm-256color',
    LANG: 'C.UTF-8',
    OPENCODE_DISABLE_AUTOUPDATE: '1',
    OPENCODE_DISABLE_MODELS_FETCH: '1',
    PROGRAM_CLERK_OPENCODE_LOG: TRACE
  };
  const tui = terminal();
  let failed = 0;

  return {
    plugin,
    cwd,
    env,
    model,
    tui,
    scriptAt: name => `node "${join(plugin, 'scripts', `${name}.mjs`)}"`,
    check: (ok, what, seen = '') => {
      if (!ok) ++failed;
      console.log(`  ${ok ? 'ok' : 'NOT OK'}: ${what}${ok || !seen ? '' : `\n${seen}`}`);
    },
    open: async () => {
      tui.start([BIN], {cwd, env});
      const started = Date.now();
      while (!/"what":"(?:server|setup)"/.test(readText(TRACE)) && Date.now() - started < LOAD_MS)
        await sleep(500);
      await sleep(15_000);
    },
    /** Runs a step in the terminal, allows what it asks, and says how often it asked. */
    go: async (step, {until = [step], cap = CAP_MS} = {}) => {
      for (const end of until) model.outputs.delete(end);
      await tui.enter(`go ${step}`);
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
      return {questions, out: String(model.outputs.get(until.at(-1)) ?? ''), seen: tui.screen()};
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
