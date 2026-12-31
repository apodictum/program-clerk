// Inside vscode.sh's container: the plugin, as Copilot CLI installs it, in VS Code's own Copilot chats.

import {existsSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {agent, copilotStage, shell} from './copilot-stage.mjs';
import {run} from './setup.mjs';
import {BRIEF} from './stand-in.mjs';
import {openWindow, until} from './vscode-window.mjs';

const PROJECT = 'pc-test-sandbox';
const ALLOW = 'Allow Once';
// Past the time for which a hook trusts the holder it last saw.
const SEEN_MS = 11_000;

const stage = await copilotStage(PROJECT, {
  'GET /system/resume-brief': BRIEF,
  'POST /notes/query': {body: {items: [], total: 0}}
});
const {api, check, cwd, env, model, pkg} = stage;
console.log('VS Code:', run('code', ['--version']).split(/\r?\n/)[0]);
const window = await openWindow({cwd, env, base: model.base, id: 'gpt-5.6-terra'});

const isShown = async text => (await window.texts()).includes(text);
// VS Code reads a person's own models only once they look for one.
await window.click('Copilot Fusion');
await window.click('Add Models');
await until("the stand-in among the person's models", () => isShown('Stub'));
await window.press('Escape');

const begins = async step => {
  model.outputs.delete(step);
  await window.click('Chat with Copilot');
  await window.type(`go ${step}`);
  await window.press('Enter');
};
/** Types a prompt and allows what VS Code asks about; the call's output, and the questions' texts. */
const turn = async step => {
  const asked = [];
  await begins(step);
  await until(`the end of "${step}"`, async () => {
    const texts = await window.texts();
    if (texts.includes(ALLOW)) {
      asked.push(texts.join(' '));
      await window.click(ALLOW);
      await sleep(500);
    }
    return model.outputs.has(step);
  });
  await window.shot(step);
  await sleep(1500);
  return {out: JSON.stringify(model.outputs.get(step)), asked};
};

// Its edit tool is a function here, which takes the patch as an argument.
const edit = path => ({
  type: 'function_call',
  name: 'apply_patch',
  arguments: JSON.stringify({
    input: ['*** Begin Patch', `*** Add File: ${path}`, '+hi', '*** End Patch'].join('\n')
  })
});
let files = 0;
const edits = async (through = name => name) => {
  const name = `file${++files}`;
  const path = join(cwd, `${name}.txt`);
  model.steps.set(name, edit(path));
  const {out} = await turn(through(name));
  return {done: existsSync(path), out};
};
const holder = () => [...api.leases.values()].map(lease => lease.holder).join(', ');
const newChat = () => window.command('Chat: New Chat');

console.log('\n== a chat');
const own = await edits();
check(own.done, 'an edit goes through', own.out);
const first = holder();
check(first !== '', 'under a lease of its own');
const given = JSON.stringify(model.requests.at(-1).input);
check(given.split('[pc] lease').length === 2, "a start's lines reach the model, once");
const asked = JSON.stringify(model.requests.at(-1));
const missing = readdirSync(join(pkg, 'skills')).filter(name => !asked.includes(`<name>${name}<`));
check(
  !missing.length,
  "and the plugin's skills",
  `${missing}: ${asked.match(/.{300}pickup.{300}/)?.[0]}`
);

model.steps.set('script', shell(`node "${join(pkg, 'scripts', 'queue.mjs')}" list ${PROJECT}`));
const script = await turn('script');
check(script.asked.length === 1, 'VS Code asks once about a script of ours', script.out);
check(!/Program Clerk's scripts/.test(script.asked.join()), "and not by the plugin's question");

const helped = await edits(name => {
  model.steps.set('helper', agent(`go ${name}`));
  return 'helper';
});
check(helped.done, "an agent's edit is its session's", helped.out);

console.log('\n== another chat');
await newChat();
const passed = await edits();
check(passed.done && holder() !== first, "an idle chat's checkout passes", passed.out);
const second = holder();

// A command that VS Code runs unasked.
model.steps.set('busy', shell('sleep 25'));
await begins('busy');
await sleep(4000);
await newChat();
const refused = await edits();
check(!refused.done && /at work now/.test(refused.out), 'and a busy one keeps it', refused.out);
check(holder() === second && !model.outputs.has('busy'), 'its lease too, while it works');
await until('the busy turn', () => model.outputs.has('busy'));

console.log("\n== under another agent's lease");
const [resource, lease] = [...api.leases][0];
api.leases.set(resource, {...lease, holder: 'another-host/0a1b2c3d', token: 'theirs'});
await sleep(SEEN_MS);
const held = await edits();
check(!held.done && /Edit blocked/.test(held.out), 'an edit is refused', held.out);
check(/another-host/.test(held.out), 'and the model is told who holds it', held.out);

await stage.finish();
