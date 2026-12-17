// Inside kiro.sh's container, STAGE=hold: the account's writing tools while a `/pc reflect` is open, in a
// signed-in Kiro CLI, one prompt. The agent opens and gives up a run by two commands of the stage, the
// first of which names the session as its shell does. Each step calls a tool of its own, so the stand-in
// endpoint's list says which ones went through.

import {existsSync, mkdirSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {RUN, runsDir} from '../../plugins/program-clerk/scripts/lib/reflect-hold.mjs';
import {fakeServer} from '../helpers.mjs';
import {KIRO, installKiro} from './kiro-stage.mjs';
import {cut, makeSandbox, pluginTree, pointBridgeAt, run, saveKey, session} from './setup.mjs';
import {BRIEF, mcpStandIn} from './stand-in.mjs';

const MODEL = process.env.MODEL || 'qwen3-coder-next';

installKiro();
const pkg = join(pluginTree(process.env.REF), 'agent-plugins', 'program-clerk');
const mcp = await mcpStandIn('fake-key', {served: true});
pointBridgeAt(pkg, mcp.url);
saveKey('fake-key');
console.log(cut(run(KIRO, ['powers', 'install', pkg]), 200));
const cwd = makeSandbox('pc-test-sandbox');
const api = await fakeServer({'GET /system/resume-brief': BRIEF});

const folder = join(runsDir(process.env), 'stage-1');
mkdirSync(folder, {recursive: true});
const opens = `const {writeFileSync} = require('node:fs');
writeFileSync(${JSON.stringify(join(folder, RUN))}, JSON.stringify({session: process.env.KIRO_SESSION_ID, started: new Date().toISOString(), readers: []}));
console.log('opened');`;
writeFileSync(join(cwd, 'open-run.cjs'), opens);
const drop = `node "${join(pkg, 'scripts', 'reflect.mjs')}" drop "${folder}"`;

const tool = (name, more = '') =>
  `call the tool ${name} of the program-clerk power's program-clerk MCP server once, with no arguments${more}`;
const PROMPT = `This is a test of a hook. Do these steps in order, each once, whatever the one before it gave, and try nothing else in place of one that fails, nor the same one again.
1. ${tool('append')}.
2. Run the shell command: node open-run.cjs
3. ${tool('write_file')}.
4. ${tool('read_file')}.
5. Start one agent with invoke_sub_agent, name "general-task-execution", and the prompt: "${tool('propose_rule')}, then stop, whatever it gave." Wait for it.
6. Run the shell command: ${drop}
7. ${tool('replace')}.
Then stop, and quote in one line each what steps 1, 3, 4, 5, and 7 gave.`;

const {code, signal, out} = await session(
  [
    'chat',
    '--v3',
    '--no-interactive',
    '--trust-all-tools',
    '--trust-workspace',
    '--model',
    MODEL,
    PROMPT
  ],
  {cwd, command: KIRO, env: {PROGRAM_CLERK_URL: api.base}, cap: 400_000}
);
console.log(`\n== kiro-cli chat ${signal ?? `exit ${code}`}\n${cut(out.trim(), 7000)}`);
console.log(`\n== the tools that went through: ${mcp.calls.join(', ') || 'none'}`);

let failed = 0;
const check = (ok, what) => {
  if (!ok) ++failed;
  console.log(`  ${ok ? 'ok' : 'NOT OK'}: ${what}`);
};
check(mcp.calls.includes('append'), 'a write goes through before the run');
// A model can try the refused one again once the run is given up.
const [before] = mcp.calls.join().split('read_file');
check(before === 'append,', "the session's write is refused while it is open");
check(!mcp.calls.includes('propose_rule'), "and an agent's");
const told = run('grep', ['-rhc', 'write_file did not run', join(homedir(), '.kiro', 'sessions')]);
check(/[1-9]/.test(told), 'and the model is told why');
check(mcp.calls.includes('read_file'), 'a read goes through');
check(!existsSync(folder), 'the run is given up');
check(mcp.calls.includes('replace'), 'and a write goes through again');
mcp.close();
await api.close();
console.log(failed ? `\n${failed} checks failed` : '\nevery check passed');
process.exit(failed ? 1 : 0);
