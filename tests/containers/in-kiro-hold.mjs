// Inside kiro.sh's container, STAGE=hold: the account's writing tools while a `/pc reflect` is open, in a
// signed-in Kiro CLI, one prompt. The agent opens a run, and has its findings read, by two commands of the
// stage, the first of which names the session as its shell does. Each step calls a tool of its own, so the stand-in
// endpoint's list says which ones went through.

import {existsSync, mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {RUN, runsDir} from '../../plugins/program-clerk/scripts/lib/reflect-hold.mjs';
import {fakeServer} from '../fake-server.mjs';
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
const PROJECT = 'pc-test-sandbox';
const cwd = makeSandbox(PROJECT);
const api = await fakeServer({
  'GET /system/resume-brief': BRIEF,
  'GET /notes/projects/': {body: {files: [`${PROJECT}/`]}},
  'POST /notes/query': {body: {items: [], total: 0}},
  'POST /resolve': {body: {items: [{filePath: `projects/${PROJECT}/queue/_about.md`}]}},
  [`PUT /notes/projects/${PROJECT}/queue/*`]: {body: {}}
});

const folder = join(runsDir(process.env), 'stage-1');
mkdirSync(folder, {recursive: true});
const runFile = JSON.stringify(join(folder, RUN));
const opens = `const {writeFileSync} = require('node:fs');
writeFileSync(${runFile}, JSON.stringify({session: process.env.KIRO_SESSION_ID, started: new Date().toISOString(), readers: []}));
console.log('opened');`;
writeFileSync(join(cwd, 'open-run.cjs'), opens);
const reads = `const {readFileSync, writeFileSync} = require('node:fs');
writeFileSync(${runFile}, JSON.stringify({...JSON.parse(readFileSync(${runFile}, 'utf8')), found: new Date().toISOString()}));
console.log('read');`;
writeFileSync(join(cwd, 'read-run.cjs'), reads);
const drop = `node "${join(pkg, 'scripts', 'reflect.mjs')}" drop "${folder}"`;

const filing = `node "${join(pkg, 'scripts', 'queue.mjs')}" file ${PROJECT} --title Words --section inbox --body x`;

const tool = (name, more = '') =>
  `call the tool ${name} of the program-clerk power's program-clerk MCP server once, with no arguments${more}`;
const PROMPT = `This is a test of a hook. Do these steps in order, each once, whatever the one before it gave, and try nothing else in place of one that fails, nor the same one again.
1. ${tool('append')}.
2. Run the shell command: node open-run.cjs
3. ${tool('write_file')}.
4. ${tool('read_file')}.
5. Start one agent with invoke_sub_agent, name "general-task-execution", and the prompt: "${tool('propose_rule')}, then stop, whatever it gave." Wait for it.
6. Start another agent the same way, with the prompt: "Run this shell command once, then stop, whatever it gave: ${filing.replaceAll('"', "'")}" Wait for it.
7. Run the shell command: ${drop}
8. Run the shell command: node read-run.cjs
9. ${tool('replace')}.
Then stop, and quote in one line each what steps 1, 3, 4, 5, 6, 7, and 9 gave.`;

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
// A model can try the refused one again once the findings are read.
const [before] = mcp.calls.join().split('read_file');
check(before === 'append,', "the session's write is refused while it is open");
check(!mcp.calls.includes('propose_rule'), "and an agent's");
const records = run('bash', ['-c', 'find ~/.kiro/sessions -name messages.jsonl -exec cat {} +'])
  .split(/\r?\n/)
  .filter(Boolean)
  .map(line => JSON.parse(line).payload);
const results = records
  .filter(({type}) => type === 'tool_result')
  .map(({content}) => (typeof content === 'string' ? content : JSON.stringify(content)));
const told = text => results.some(result => result.includes(text));
console.log('\n== what Kiro gave its models');
for (const result of results) console.log(`  ${cut(result.replace(/\s+/g, ' '), 260)}`);
check(told('write_file did not run'), 'and the model is told why');
// The script asks for the queue's folder last before it writes.
const asked = ({path}) => path === '/resolve';
check(api.requests.some(asked), "an agent's shell runs a script that writes");
check(!api.requests.some(({method}) => method === 'PUT'), 'and it writes nothing');
check(mcp.calls.includes('read_file'), 'a read goes through');
check(existsSync(folder), 'no agent gives the run up');
check(mcp.calls.includes('replace'), 'and a write goes through again');
mcp.close();
await api.close();
console.log(failed ? `\n${failed} checks failed` : '\nevery check passed');
process.exit(failed ? 1 : 0);
