// Runs inside the base test image for opencode.sh: the latest OpenCode of one major version from its
// GitHub release, the plugin added from a Git spec of a commit of the mounted checkout, as a person
// adds it from GitHub, and two headless sessions on a stand-in API with a model on OpenRouter. The
// first creates a file and edits it, then quotes every `[pc]` line it was given and names the Program
// Clerk skills it can load; the second tries the edit while another holder has the lease. Prints each
// session's whole output, the file, the requests the plugin's hooks made, OpenCode's MCP servers, and
// the glue's own record of each event with the process that ran it.
// The OpenRouter key goes into OpenCode's configuration, never into a session's environment, and is
// masked in everything printed.

import {existsSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {fakeServer} from '../helpers.mjs';
import {GATE_FILE, makeSandbox, pluginTree, run, session} from './setup.mjs';
import {BRIEF} from './stand-in.mjs';

const MAJOR = process.env.OPENCODE_MAJOR;
const MODEL = process.env.MODEL ?? '';
const KEY = process.env.OPENROUTER_API_KEY ?? '';
delete process.env.OPENROUTER_API_KEY;
const wrong = [
  ...(['1', '2'].includes(MAJOR) ? [] : ['OPENCODE_MAJOR, 1 or 2']),
  ...(KEY ? [] : ['OPENROUTER_API_KEY, the key the model runs on']),
  ...(MODEL ? [] : ['MODEL, the model OpenCode names'])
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

const STALL_CAP = [
  '-fsSL',
  '--connect-timeout',
  '20',
  '--speed-limit',
  '1024',
  '--speed-time',
  '30',
  '--retry',
  '3'
];

// The newest release of the major version, among the latest hundred.
const latestTag = async () => {
  const answer = await fetch(
    'https://api.github.com/repos/anomalyco/opencode/releases?per_page=100',
    {headers: {accept: 'application/vnd.github+json'}, signal: AbortSignal.timeout(30_000)}
  );
  if (!answer.ok) throw new Error(`GitHub's releases: HTTP ${answer.status}`);
  const pattern = new RegExp(`^v${MAJOR}\\.\\d+\\.\\d+$`);
  const tag = (await answer.json()).map(release => release.tag_name).find(t => pattern.test(t));
  if (!tag) throw new Error(`no OpenCode ${MAJOR} release among the latest hundred`);
  return tag;
};

const installOpenCode = async () => {
  const tag = await latestTag();
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const dir = join(HOME, `opencode-${MAJOR}`);
  mkdirSync(dir, {recursive: true});
  const url = `https://github.com/anomalyco/opencode/releases/download/${tag}/opencode-linux-${arch}.tar.gz`;
  const archive = join(dir, 'opencode.tar.gz');
  // A stall ends after 30 seconds under 1 KB/s, and curl tries again thrice, waiting longer each time.
  run('curl', [...STALL_CAP, '-o', archive, url]);
  run('tar', ['xzf', archive, '-C', dir]);
  const binary = join(dir, 'opencode');
  console.log(`opencode ${tag}:`, run(binary, ['--version']));
  return binary;
};

// OpenCode adds a plugin from a Git spec, so the commit, or the working tree, becomes a branch.
const pluginSpec = () => {
  const plugin = pluginTree(process.env.REF);
  if (!existsSync(join(plugin, '.git'))) {
    run('git', ['init', '-q'], {cwd: plugin});
    run('git', ['add', '-A'], {cwd: plugin});
    run('git', [...WHO, 'commit', '-q', '-m', 'the working tree'], {cwd: plugin});
  }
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

const opencode = await installOpenCode();
configure(pluginSpec());
const cwd = makeSandbox('pc-test-sandbox');

// The glue's own record of each event, with the process that ran it (PROGRAM_CLERK_OPENCODE_LOG).
const TRACE = join(HOME, 'opencode-trace.jsonl');

// OpenCode 2 runs its plugins in one shared background service, which keeps the environment of the
// session that started it, so both sessions talk to one stand-in.
const api = await fakeServer({'GET /system/resume-brief': BRIEF});

const ocSession = async (label, prompt) => {
  const from = api.requests.length;
  const result = await session(['run', '--model', MODEL, prompt], {
    cwd,
    command: opencode,
    env: {
      PROGRAM_CLERK_URL: api.base,
      PROGRAM_CLERK_KEY: 'fake-key',
      PROGRAM_CLERK_OPENCODE_LOG: TRACE
    }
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

await ocSession(`OpenCode ${MAJOR}, no other holder`, PROMPT);
const resource = api.requests.find(r => r.path === '/leases/claim')?.json?.resource;

try {
  console.log(
    `\n== opencode mcp list\n${masked(run(opencode, ['mcp', 'list'], {cwd, timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe']}))}`
  );
} catch (error) {
  console.log(`\n== opencode mcp list failed: ${masked(error.stderr ?? error.message)}`);
}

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
