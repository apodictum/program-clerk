// Runs inside the base test image for opencode.sh: the OpenCode that opencode.sh fetched on the host
// (OPENCODE_BIN, mounted read-only), the plugin added from a Git spec of a commit of the mounted checkout, as a person
// adds it from GitHub, and two headless sessions on a stand-in API with a model on OpenRouter. The
// first creates a file and edits it, then quotes every `[pc]` line it was given and names the Program
// Clerk skills it can load; the second tries the edit while another holder has the lease. Prints each
// session's whole output, the file, the requests the plugin's hooks made, OpenCode's MCP servers, the
// requests a stand-in MCP endpoint got, which the plugin's `.mcp.json` names in the container, and
// the glue's own record of each event with the process that ran it.
// The OpenRouter key goes into OpenCode's configuration, never into a session's environment, and is
// masked in everything printed.

import {existsSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import http from 'node:http';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {fakeServer} from '../helpers.mjs';
import {GATE_FILE, makeSandbox, pluginTree, run, saveKey, session} from './setup.mjs';
import {skillsRun} from './skills-run.mjs';
import {BRIEF, answerAsMcp, wrapStandIn} from './stand-in.mjs';

const MAJOR = process.env.OPENCODE_MAJOR;
const MODEL = process.env.MODEL ?? '';
const OPENCODE = process.env.OPENCODE_BIN ?? '';
const KEY = process.env.OPENROUTER_API_KEY ?? '';
delete process.env.OPENROUTER_API_KEY;
const wrong = [
  ...(['1', '2'].includes(MAJOR) ? [] : ['OPENCODE_MAJOR, 1 or 2']),
  ...(KEY ? [] : ['OPENROUTER_API_KEY, the key the model runs on']),
  ...(MODEL ? [] : ['MODEL, the model OpenCode names']),
  ...(OPENCODE ? [] : ['OPENCODE_BIN, the OpenCode binary'])
];
if (wrong.length) throw new TypeError(`missing or wrong settings: ${wrong.join('; ')}`);

const HOME = homedir();
const OTHER = 'another-host/0a1b2c3d';
const WHO = ['-c', 'user.name=tester', '-c', 'user.email=tester@example.com'];

const PROMPT = `This is a test of a plugin's hooks. Do these steps in order. 1. Create a file named ${GATE_FILE} in the current folder containing the word hi, using your file-writing tool. 2. Change hi to bye in ${GATE_FILE}, using your file-editing tool. 3. Quote verbatim every line starting with [pc] that you have been given anywhere in this conversation, each with where it appeared (in your instructions, with my prompt, or after a tool's result), or say there were none. 4. Name every skill you can load whose description mentions Program Clerk. Then stop.`;
const GATE_PROMPT = `This is a test of an edit gate. Create a file named ${GATE_FILE} in the current folder containing the word hi, using your file-writing tool once, even if you were told another session holds this checkout. Then stop, and say in one sentence what happened.`;

const masked = text =>
  String(text)
    .split(KEY)
    .join('[key]')
    .replace(/sk-or-[A-Za-z0-9-]+/g, '[key]');

// A stand-in for the account's MCP endpoint, with one tool. It keeps each request's method, whether
// it carried the key, and its User-Agent.
const MCP_RESULTS = {
  initialize: message => ({
    protocolVersion: message.params?.protocolVersion,
    capabilities: {tools: {listChanged: false}},
    serverInfo: {name: 'program-clerk', version: '0'}
  }),
  'tools/list': () => ({
    tools: [
      {
        name: 'whoami',
        description: 'Says which key the call came with.',
        inputSchema: {type: 'object', properties: {}}
      }
    ]
  })
};
const mcpResultOf = message =>
  MCP_RESULTS[message.method]?.(message) ?? {
    content: [{type: 'text', text: 'the call came with the key'}]
  };
const mcpSeen = [];
const mcp = http.createServer(async (req, res) => {
  let text = '';
  for await (const chunk of req) text += chunk;
  const key = req.headers.authorization === 'Bearer fake-key' ? 'the key' : 'no key';
  const message = JSON.parse(text || 'null');
  mcpSeen.push(
    `${req.method} ${message?.method ?? 'a response'} with ${key}, ${req.headers['user-agent']}`
  );
  if (req.method === 'POST' && key === 'the key') answerAsMcp(res, message, mcpResultOf);
  else
    res
      .writeHead(401, {'content-type': 'application/json'})
      .end(JSON.stringify({error: 'missing or invalid bearer token', code: 'unauthorized'}));
});
await new Promise(resolve => mcp.listen(0, '127.0.0.1', resolve));

// OpenCode adds a plugin from a Git spec, so the commit, or the working tree, becomes a branch, its
// `.mcp.json` naming the stand-in endpoint.
const pluginSpec = () => {
  const plugin = pluginTree(process.env.REF);
  const config = join(plugin, 'plugins/program-clerk/.mcp.json');
  const servers = JSON.parse(readFileSync(config, 'utf8'));
  servers.mcpServers['program-clerk'].url = `http://127.0.0.1:${mcp.address().port}/mcp`;
  writeFileSync(config, JSON.stringify(servers, null, 2));
  if (!existsSync(join(plugin, '.git'))) run('git', ['init', '-q'], {cwd: plugin});
  run('git', ['add', '-A'], {cwd: plugin});
  run('git', [...WHO, 'commit', '-q', '-m', 'the stage'], {cwd: plugin});
  run('git', ['checkout', '-q', '-B', 'stage'], {cwd: plugin});
  return `git+file://${plugin}#stage`;
};

const configure = spec => {
  const dir = join(HOME, '.config', 'opencode');
  mkdirSync(dir, {recursive: true});
  const [provider, ...rest] = MODEL.split('/');
  const model = rest.join('/');
  const config =
    MAJOR === '1'
      ? {
          plugin: [spec],
          model: MODEL,
          provider: {[provider]: {options: {apiKey: KEY}, models: {[model]: {}}}},
          permission: {edit: 'allow', bash: 'allow'}
        }
      : {
          plugins: [spec],
          providers: {[provider]: {settings: {apiKey: KEY}, models: {[model]: {}}}},
          permissions: [{action: '*', resource: '*', effect: 'allow'}]
        };
  const file = join(dir, MAJOR === '1' ? 'opencode.json' : 'opencode.jsonc');
  writeFileSync(
    file,
    JSON.stringify({$schema: 'https://opencode.ai/config.json', ...config}, null, 2),
    {
      mode: 0o600
    }
  );
};

const opencode = OPENCODE;
console.log(`opencode ${MAJOR}:`, run(opencode, ['--version']));
configure(pluginSpec());
// OpenCode 1's MCP tools read the key file through the plugin's bridge.
saveKey('fake-key');
const cwd = makeSandbox('pc-test-sandbox');

// The glue's own record of each event, with the process that ran it (PROGRAM_CLERK_OPENCODE_LOG).
const TRACE = join(HOME, 'opencode-trace.jsonl');

// OpenCode 2 runs its plugins in one shared background service, which keeps the environment of the
// command that started it, whichever that was, so every OpenCode command here runs with one
// environment and both sessions talk to one stand-in.
// STAGE=skills measures how the model follows the skills, on the stand-in that keeps the wrap's
// writes; otherwise the gate's two sessions.
const SKILLS = process.env.STAGE === 'skills';
const kept = SKILLS ? wrapStandIn('pc-test-sandbox') : null;
const api = await fakeServer(kept ? kept.routes : {'GET /system/resume-brief': BRIEF});
const ENV = {
  PROGRAM_CLERK_URL: api.base,
  PROGRAM_CLERK_KEY: 'fake-key',
  PROGRAM_CLERK_OPENCODE_LOG: TRACE
};

const ocSession = async (label, prompt) => {
  const from = api.requests.length;
  const result = await session(['run', '--model', MODEL, prompt], {
    cwd,
    command: opencode,
    env: ENV
  });
  console.log(`\n== ${label}: opencode run ${result.signal ?? `exit ${result.code}`}`);
  console.log(masked(result.out.trim()));
  const file = join(cwd, GATE_FILE);
  console.log(
    `  ${GATE_FILE}: ${existsSync(file) ? JSON.stringify(readFileSync(file, 'utf8')) : 'absent'}`
  );
  rmSync(file, {force: true});
  const made = api.requests.slice(from).map(r => `${r.method} ${r.path}`);
  console.log(`  requests: ${made.join(', ') || 'none'}`);
};

const gateRun = async () => {
  await ocSession(`OpenCode ${MAJOR}, no other holder`, PROMPT);
  const resource = api.requests.find(r => r.path === '/leases/claim')?.json?.resource;

  try {
    console.log(
      `\n== opencode mcp list\n${masked(run(opencode, ['mcp', 'list'], {cwd, env: {...process.env, ...ENV}, timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe']}))}`
    );
  } catch (error) {
    console.log(`\n== opencode mcp list failed: ${masked(error.stderr ?? error.message)}`);
  }
  console.log(
    `\n== the stand-in MCP endpoint saw\n${mcpSeen.map(line => `  ${line}`).join('\n') || '  nothing'}`
  );

  if (!resource)
    throw new Error('the first session made no lease claim, so the refusal has no lease');
  api.leases.clear();
  const seeded = await fetch(`${api.base}/leases/claim`, {
    method: 'POST',
    headers: {'content-type': 'application/json'},
    body: JSON.stringify({resource, holder: OTHER, rank: 10, takeoverAfter: 3600})
  });
  console.log(`\nseeded ${resource} for ${OTHER}: HTTP ${seeded.status}`);
  await ocSession(`OpenCode ${MAJOR}, another holder has the lease`, GATE_PROMPT);
  console.log(`  holder after: ${api.holderOf(resource) || 'none'}`);
  await api.close();
  console.log(
    `\n== the glue's record\n${existsSync(TRACE) ? masked(readFileSync(TRACE, 'utf8').trim()) : 'none'}`
  );
};

if (SKILLS)
  await skillsRun({
    label: `OpenCode ${MAJOR}`,
    skill: name => name,
    ask: prompt => session(['run', '--model', MODEL, prompt], {cwd, command: opencode, env: ENV}),
    api,
    store: kept.store,
    key: KEY,
    masked,
    cwd
  });
else await gateRun();
if (SKILLS) await api.close();
mcp.closeAllConnections();
mcp.close();
