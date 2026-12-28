// Inside copilot-app.sh's container: the plugin, installed by the app's own Copilot CLI, in a session of the
// app's on a stand-in model.

import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {fakeServer} from '../fake-server.mjs';
import {accountsOf, bundledCli, openApp, openSession, restoreSignIn} from './copilot-app-stage.mjs';
import {agent, patch, shell} from './copilot-stage.mjs';
import {makeSandbox, pluginTree, pointBridgeAt, run, saveKey} from './setup.mjs';
import {standInModel} from './stand-in-model.mjs';
import {BRIEF, mcpStandIn} from './stand-in.mjs';

const PROJECT = 'pc-test-sandbox';
const MODEL = 'gpt-5.6-terra';

const tree = pluginTree(process.env.REF);
const mcp = await mcpStandIn('fake-key', {served: true});
pointBridgeAt(join(tree, 'copilot', 'program-clerk'), mcp.url);
saveKey('fake-key');
const api = await fakeServer({'GET /system/resume-brief': BRIEF});
const model = await standInModel();
const cwd = makeSandbox(PROJECT);

restoreSignIn();
const app = await openApp({PROGRAM_CLERK_URL: api.base});
const cli = await bundledCli();
console.log('the app runs', run(cli, ['--version']).split(/\r?\n/)[0]);
run(cli, ['plugin', 'marketplace', 'add', tree]);
console.log(run(cli, ['plugin', 'install', 'program-clerk@program-clerk']).split(/\r?\n/)[0]);

await app.ask(
  {
    type: 'upsert_model_provider',
    provider: {
      id: 'stub',
      name: 'stub',
      kind: 'openai',
      settings: {baseUrl: model.base, wireApi: 'responses', authKind: 'none', headersJson: '{}'}
    }
  },
  'model_provider_upserted'
);
await app.ask(
  {
    type: 'upsert_provider_model',
    model: {id: 'stub-model', providerId: 'stub', modelId: MODEL, displayName: MODEL}
  },
  'provider_model_upserted'
);
const {repository} = await app.ask(
  {type: 'create_repository_from_path', path: cwd},
  'repository_created'
);
console.log('the app has the repository', repository.name);

let failed = 0;
const check = (ok, what, seen = '') => {
  if (!ok) ++failed;
  console.log(`  ${ok ? 'ok' : 'NOT OK'}: ${what}${ok || !seen ? '' : `\n${seen}`}`);
};
const opens = () => openSession(app, {cwd, model: MODEL, provider: 'stub'});
const holder = () => [...api.leases.values()].map(lease => lease.holder).join(', ');

let files = 0;
const edits = async (session, through = step => step) => {
  const name = `file${++files}`;
  const path = join(cwd, `${name}.txt`);
  model.steps.set(name, patch(`*** Add File: ${path}`, `+${name}`));
  const {out} = await session.turn(`go ${through(name)}`);
  return {done: existsSync(path), out};
};

if (!(await accountsOf(app)).length)
  throw new Error('no sign-in on the volume: run STAGE=signin of copilot-app.sh');

const one = await opens();
await one.turn('hello');
const given = JSON.stringify(model.requests.at(-1).input);
check(given.split('[pc] lease').length === 2, "a start's lines reach the model, once");
check((await edits(one)).done, 'an edit goes through');
const first = holder();

const script = `node "${join(tree, 'copilot', 'program-clerk', 'scripts', 'queue.mjs')}" list ${PROJECT}`;
model.steps.set('script', shell(script));
const {asked} = await one.turn('go script');
check(asked.length === 1, 'the app asks once about a script of ours', asked.join(', '));

const two = await opens();
const passed = await edits(two);
check(passed.done && holder() !== first, "an idle session's checkout passes", passed.out);

model.steps.set('busy', shell('sleep 12'));
const busy = two.turn('go busy');
await sleep(4000);
const refused = await edits(one);
check(!refused.done && /at work now/.test(refused.out), 'and a busy one keeps it', refused.out);
await busy;

const helped = await edits(two, name => {
  model.steps.set('helper', agent(`go ${name}`));
  return 'helper';
});
check(helped.done, "an agent's edit is its session's", helped.out);

two.remove();
await sleep(4000);
check(holder() === '', 'a deleted session lets the checkout go', holder());

await app.close();
model.close();
mcp.close();
await api.close();
console.log(failed ? `\n${failed} checks failed` : '\nevery check passed');
process.exit(failed ? 1 : 0);
