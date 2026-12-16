// What the stages in Copilot CLI's terminal interface share: the newest CLI with the plugin under test and a
// made-up key, on a stand-in model, so with no sign-in and at no cost.

import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {fakeServer} from '../helpers.mjs';
import {makeSandbox, pluginTree, run, saveKey} from './setup.mjs';
import {standInModel} from './stand-in-model.mjs';
import {mcpStandIn} from './stand-in.mjs';

export const COPILOT = join(homedir(), '.local', 'bin', 'copilot');
export const COPILOT_HOME = join(homedir(), 'copilot-home');
export const MODEL = 'stub/gpt-5.6-terra';

// ── its calls ───────────────────────────────────────────────────────────

export const shell = (command, more) => ({
  type: 'function_call',
  name: 'bash',
  arguments: JSON.stringify({command, description: 'run it', ...more})
});
export const agent = (prompt, type = 'general-purpose', mode = 'sync') => ({
  type: 'function_call',
  name: 'task',
  arguments: JSON.stringify({
    agent_type: type,
    name: 'helper',
    description: 'Help',
    prompt,
    mode
  })
});

export const patch = (...lines) => ({
  type: 'custom_tool_call',
  name: 'apply_patch',
  input: ['*** Begin Patch', ...lines, '*** End Patch'].join('\n')
});

export const copilotStage = async (project, routes) => {
  run('npm', ['install', '-g', '--prefix', join(homedir(), '.local'), '@github/copilot'], {
    timeout: 600_000
  });
  mkdirSync(COPILOT_HOME, {recursive: true, mode: 0o700});
  const tree = pluginTree(process.env.REF);
  const pkg = join(tree, 'agent-plugins', 'program-clerk');
  const mcp = await mcpStandIn('fake-key', {served: true});
  const mcpFile = join(pkg, 'mcp.json');
  writeFileSync(
    mcpFile,
    readFileSync(mcpFile, 'utf8').replace(/https:\/\/api\.programclerk\.dev[^"]*/, mcp.url)
  );
  const api = await fakeServer(routes);
  saveKey('fake-key');
  const cwd = makeSandbox(project);
  const model = await standInModel();
  const json = (name, value) => writeFileSync(join(COPILOT_HOME, name), JSON.stringify(value));
  json('providers.json', {
    providers: [
      {name: 'stub', type: 'openai', wireApi: 'responses', baseUrl: model.base, apiKey: 'x'}
    ],
    models: [{id: 'gpt-5.6-terra', provider: 'stub'}]
  });
  json('config.json', {trustedFolders: [cwd]});
  const env = {COPILOT_HOME, PROGRAM_CLERK_URL: api.base, TERM: 'xterm-256color'};
  const copilot = args => run(COPILOT, args, {env: {...process.env, ...env}});
  console.log('copilot:', copilot(['--version']).split(/\r?\n/)[0]);
  copilot(['plugin', 'marketplace', 'add', tree]);
  console.log(copilot(['plugin', 'install', 'program-clerk@program-clerk']).split(/\r?\n/)[0]);
  let failed = 0;

  return {
    pkg,
    cwd,
    env,
    api,
    model,
    check: (ok, what, seen = '') => {
      if (!ok) ++failed;
      console.log(`  ${ok ? 'ok' : 'NOT OK'}: ${what}${ok || !seen ? '' : `\n${seen}`}`);
    },
    open: async (tui, flags = []) => {
      tui.start([COPILOT, '--model', MODEL, ...flags], {cwd, env});
      await sleep(8000);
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
