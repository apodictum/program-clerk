// What the stages in Goose's terminal share: the plugin under test, installed from a repository, and a
// made-up key, at Goose's default settings, on a stand-in model or a real one.

import {existsSync, mkdirSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {wholeListAddress} from '../../plugins/program-clerk/scripts/lib/skill-tools.mjs';
import {fakeServer} from '../helpers.mjs';
import {makeSandbox, pluginTree, run, saveKey} from './setup.mjs';
import {mcpStandIn} from './stand-in.mjs';
import {plainOf, standInModel} from './stand-in-model.mjs';
import {terminal} from './terminal.mjs';

export const GOOSE = '/goose/goose';
const WHO = ['-c', 'user.name=tester', '-c', 'user.email=tester@example.com'];
const CAP_MS = 60_000;
const START_MS = 12_000;
// Goose's own question about a call, which its default mode never puts.
export const ASKED = /do you allow|Allow Always|Allow Once/i;

/** Goose installs a plugin from a Git URL, so the commit, or the working tree, becomes a repository. */
export const pluginRepo = () => {
  const plugin = pluginTree(process.env.REF);
  if (!existsSync(join(plugin, '.git'))) {
    run('git', ['init', '-q'], {cwd: plugin});
    run('git', ['add', '-A'], {cwd: plugin});
    run('git', [...WHO, 'commit', '-q', '-m', 'the working tree'], {cwd: plugin});
  }
  return plugin;
};

// ── the tools ───────────────────────────────────────────────────────────

const call = (name, args) => ({type: 'function_call', name, arguments: JSON.stringify(args)});
export const shell = command => call('shell', {command});
export const reads = path => shell(`cat '${path}'`);
export const writes = (path, content) => call('write', {path, content});
/** Starts an agent, with Goose's own tools, or with all that the session has. */
export const helper = (instructions, {all = false} = {}) =>
  call('delegate', {instructions, ...(all ? {} : {extensions: ['developer']})});
/** Goose has an agent end its work by this call, and asks it again until it does. */
export const ends = summary => call('final_output', {summary});

/**
 * `config`: lines of the person's own in Goose's config.yaml. `tools`: the account's MCP server is there,
 * at the README's address. `real`: a model of OpenRouter's, `{model, key}`, in place of the stand-in.
 */
export const gooseStage = async (project, routes, {config = [], tools = false, real} = {}) => {
  console.log('\n== goose', run(GOOSE, ['--version']));
  const folder = join(homedir(), '.config', 'goose');
  mkdirSync(folder, {recursive: true});
  const model = await standInModel();
  const mcp = await mcpStandIn('fake-key', {served: true});
  const extension = {
    ...{
      enabled: true,
      type: 'streamable_http',
      name: 'program-clerk',
      description: '',
      timeout: 300
    },
    uri: wholeListAddress(mcp.url, {sweeps: true}),
    // A key in place of the sign-in, which needs a person in a browser.
    headers: {authorization: 'Bearer fake-key'}
  };
  const settings = [
    'GOOSE_TELEMETRY_ENABLED: false',
    ...(tools ? [`extensions: ${JSON.stringify({'program-clerk': extension})}`] : []),
    ...config
  ];
  writeFileSync(join(folder, 'config.yaml'), `${settings.join('\n')}\n`);
  const secret = real
    ? `OPENROUTER_API_KEY: ${JSON.stringify(real.key)}`
    : 'OPENAI_API_KEY: made-up';
  writeFileSync(join(folder, 'secrets.yaml'), `${secret}\n`, {mode: 0o600});
  const keyring = {GOOSE_DISABLE_KEYRING: '1'};
  run(GOOSE, ['plugin', 'install', `file://${pluginRepo()}`], {
    env: {...process.env, ...keyring},
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const plugin = join(
    homedir(),
    ...['.agents', 'plugins', 'program-clerk', 'plugins', 'program-clerk']
  );
  saveKey('fake-key');
  const cwd = makeSandbox(project);
  const api = await fakeServer(routes);
  const env = {
    ...keyring,
    PROGRAM_CLERK_URL: api.base,
    TERM: 'xterm-256color',
    LANG: 'C.UTF-8',
    ...(real
      ? {GOOSE_PROVIDER: 'openrouter', GOOSE_MODEL: real.model}
      : {
          GOOSE_PROVIDER: 'openai',
          GOOSE_MODEL: 'stand-in',
          OPENAI_HOST: new URL(model.base).origin,
          // Goose speaks the stand-in's API by itself only with a model whose name it knows.
          OPENAI_BASE_PATH: 'v1/responses'
        })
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
    open: async (on = tui) => {
      on.start([GOOSE, 'session'], {cwd, env});
      await sleep(START_MS);
    },
    /** Runs a step in the terminal, and says whether Goose asked the person anything. */
    go: async (step, {cap = CAP_MS, typed = `go ${step}`} = {}) => {
      model.outputs.delete(step);
      await tui.enter(typed);
      const started = Date.now();
      let asked = false;
      while (!model.outputs.has(step) && Date.now() - started < cap) {
        await sleep(300);
        asked ||= ASKED.test(tui.screen());
      }
      await sleep(2000);
      return {asked, out: plainOf(model.outputs.get(step)), seen: tui.screen()};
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
