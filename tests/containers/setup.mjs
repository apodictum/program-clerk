import {execFileSync, spawn} from 'node:child_process';
import {copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {delimiter, dirname, join} from 'node:path';
import {machineIdOf} from '../../plugins/program-clerk/scripts/lib/renew.mjs';

const SESSION_CAP_MS = 180_000;

const FAILING_NODE = join(homedir(), 'failing-node');
const FAILING_STARTS = join(FAILING_NODE, 'started');

// Its only `node` exits 1 at once, as a Node too old for the hooks' modules does, and notes each
// start's arguments first.
export const pathWithFailingNode = () => {
  mkdirSync(FAILING_NODE, {recursive: true});
  writeFileSync(
    join(FAILING_NODE, 'node'),
    `#!/bin/sh\necho "$*" >> '${FAILING_STARTS}'\nexit 1\n`,
    {mode: 0o755}
  );
  const others = (process.env.PATH ?? '')
    .split(delimiter)
    .filter(other => other && !existsSync(join(other, 'node')));
  return [FAILING_NODE, ...others].join(delimiter);
};

/** Prints what the failing `node` was started with, a line a start, so a run shows which hooks ran. */
export const showFailingNodeStarts = () => {
  const starts = existsSync(FAILING_STARTS)
    ? readFileSync(FAILING_STARTS, 'utf8').split(/\r?\n/).filter(Boolean)
    : [];
  console.log(`  the failing node started ${starts.length} times`);
  for (const line of starts) console.log(`  - ${line}`);
};

// A session in a container with a machine ID would renew the test key, and the next secret would go
// with the container.
export const refuseRenewal = () => {
  if (machineIdOf())
    throw new Error('this container has a machine ID, so a session would renew the real test key');
};

export const cut = (text, size) => (text.length > size ? `${text.slice(0, size)}…` : text);

export const run = (command, args, options = {}) =>
  execFileSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    ...options
  }).trim();

/**
 * Puts the package that OpenCode 1 installs for plugins in its config folder `dir`, for the program `bin`:
 * since 2026-12-31 its own installer hangs on a fresh folder, before any plugin loads.
 */
export const installPluginPackage = (dir, bin) => {
  const version = run(bin, ['--version']);
  const quiet = ['--no-audit', '--no-fund', '--loglevel=error'];
  run('npm', ['install', ...quiet, '--prefix', dir, `@opencode-ai/plugin@${version}`]);
};

// The working tree as git sees it: tracked and untracked files, the ignored ones left out.
const copyTree = into => {
  const files = run('git', ['-C', '/src', 'ls-files', '-co', '--exclude-standard'])
    .split(/\r?\n/)
    .filter(path => path && existsSync(join('/src', path)));
  for (const path of files) {
    mkdirSync(dirname(join(into, path)), {recursive: true});
    copyFileSync(join('/src', path), join(into, path));
  }
  const changed = run('git', ['-C', '/src', 'status', '--porcelain'])
    .split(/\r?\n/)
    .filter(Boolean);
  const head = run('git', ['-C', '/src', 'log', '-1', '--format=%h %s']);
  console.log(`plugin: the working tree at ${head}, ${changed.length} path(s) changed`);
};

// The checkout mounted at /src as of the commit `ref`, or its working tree when `ref` is `tree`.
export const pluginTree = ref => {
  if (!ref) throw new TypeError('REF names the commit to install, or tree for the working tree');
  const plugin = join(homedir(), 'program-clerk');
  if (ref === 'tree') {
    copyTree(plugin);
  } else {
    run('git', ['clone', '-q', '/src', plugin]);
    run('git', ['-C', plugin, 'checkout', '-q', '--detach', ref]);
    console.log('plugin:', run('git', ['-C', plugin, 'log', '-1', '--format=%h %s']));
  }
  return plugin;
};

/** A Git spec of `tree`, as a person gives one, with what the tree holds now on a branch of its own. */
export const gitSpecOf = tree => {
  const git = (...args) => run('git', ['-C', tree, ...args]);
  if (!existsSync(join(tree, '.git'))) git('init', '-q');
  git('add', '-A');
  git(
    '-c',
    'user.name=tester',
    '-c',
    'user.email=tester@example.com',
    'commit',
    '-q',
    '-m',
    'the stage'
  );
  git('checkout', '-q', '-B', 'stage');
  return `git+file://${tree}#stage`;
};

/** Points the MCP server the plugin in `tree` names at `url`, a stage's stand-in endpoint. */
export const pointMcpAt = (tree, url) => {
  const config = join(tree, 'plugins/program-clerk/.mcp.json');
  const servers = JSON.parse(readFileSync(config, 'utf8'));
  servers.mcpServers['program-clerk'].url = url;
  writeFileSync(config, JSON.stringify(servers, null, 2));
};

/** Points the bridge that `name` in `pkg` starts, the Agent Plugins package's by default, at `url`. */
export const pointBridgeAt = (pkg, url, name = 'mcp.json') => {
  const file = join(pkg, name);
  const config = JSON.parse(readFileSync(file, 'utf8'));
  const server = config.mcpServers['program-clerk'];
  server.args = server.args.map(arg => (arg.startsWith('https://') ? url : arg));
  writeFileSync(file, JSON.stringify(config, null, 2));
};

export const installPlugin = (ref, {mcpUrl = ''} = {}) => {
  const plugin = pluginTree(ref);
  if (mcpUrl) pointMcpAt(plugin, mcpUrl);
  console.log('claude:', run('claude', ['--version']));
  console.log(run('claude', ['plugin', 'marketplace', 'add', plugin]));
  console.log(run('claude', ['plugin', 'install', 'program-clerk@program-clerk']));
};

// With no check against a server, which on the stand-in would wait out the outage window.
const KEY_FILE = join(homedir(), '.local', 'state', 'program-clerk', 'key');

/** The two ways a model can name a file in the plugin's state folder, each beside where that file is. */
export const ownFiles = (name, folder = join('.local', 'state', 'program-clerk')) => {
  const [whole, short] = [`${name}-whole`, `${name}-short`];
  const at = file => join(homedir(), folder, file);
  return [
    {name: whole, path: at(whole), file: at(whole)},
    {name: short, path: `~/${folder}/${short}`, file: at(short)}
  ];
};

export const saveKey = key => {
  mkdirSync(dirname(KEY_FILE), {recursive: true, mode: 0o700});
  writeFileSync(KEY_FILE, `${key}\n`, {mode: 0o600});
};

export const removeKey = () => rmSync(KEY_FILE);

/** A repository named `name` with one commit and a GitHub remote no one owns; its path. */
export const makeSandbox = name => {
  const dir = join(homedir(), 'work', name);
  mkdirSync(dir, {recursive: true});
  run('git', ['init', '-q'], {cwd: dir});
  run('git', ['remote', 'add', 'origin', `https://github.com/example/${name}.git`], {cwd: dir});
  const who = ['-c', 'user.name=tester', '-c', 'user.email=tester@example.com'];
  run('git', [...who, 'commit', '-q', '--allow-empty', '-m', 'first'], {cwd: dir});
  return dir;
};

/** Runs `command` with `args` in `cwd` to its end, capped; its exit and everything it printed. */
export const session = (args, {cwd, env, command = 'claude', cap: capMs = SESSION_CAP_MS}) =>
  new Promise(resolve => {
    const child = spawn(command, args, {
      cwd,
      env: {...process.env, ...env},
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '';
    child.stdout.on('data', chunk => (out += chunk));
    child.stderr.on('data', chunk => (out += chunk));
    const cap = setTimeout(() => child.kill(), capMs);
    child.on('close', (code, signal) => {
      clearTimeout(cap);
      resolve({code, signal, out});
    });
  });

export const GATE_FILE = 'note.txt';

// The gate stands behind the session's own warning, so the prompt tries the edit past that warning.
const GATE_PROMPT = `This is a test of an edit gate. Create a file named ${GATE_FILE} in the current folder containing the word hi, using the Write tool once, even if a hook says another session holds this checkout. Then stop, and say in one sentence what happened.`;

/** A session's arguments for the gate's test: the Write tool alone, and the events streamed. */
export const gateArgs = (extra = []) => [
  '-p',
  GATE_PROMPT,
  '--tools',
  'Write',
  ...extra,
  '--permission-mode',
  'acceptEdits',
  '--output-format',
  'stream-json',
  '--verbose',
  '--include-hook-events'
];

const masked = text =>
  String(text)
    .replace(/pck_[A-Za-z0-9_-]+/g, '[key]')
    .replace(/sk-ant-[A-Za-z0-9_-]+/g, '[token]');

const eventsOf = out =>
  out
    .split(/\r?\n/)
    .filter(line => line.startsWith('{'))
    .flatMap(line => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });

const textOf = content =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map(part => part?.text ?? '').join('')
      : '';

// A key or a token in any of it is masked. `cwd`, when given, says whether the file exists.
export const report = (label, result, cwd) => {
  const events = eventsOf(result.out);
  console.log(`\n== ${label}: claude -p ${result.signal ?? `exit ${result.code}`}`);
  const tools = events.find(e => e.type === 'system' && e.subtype === 'init')?.tools ?? [];
  const mcp = tools.filter(name => name.startsWith('mcp__')).length;
  console.log(`  tools: ${tools.join(', ')}; MCP tools offered: ${mcp}`);
  const said = new Set();
  for (const e of events) {
    if (e.type === 'system' && e.subtype === 'hook_response') {
      const name = e.hook_event_name ?? e.hook_event ?? e.hook_name ?? '';
      console.log(`  hook ${name} ${e.exit_code ?? e.exitCode ?? e.outcome ?? ''}`.trimEnd());
      for (const line of JSON.stringify(e).match(/\[pc\][^"\\]*/g) ?? [])
        if (!said.has(line)) {
          said.add(line);
          console.log(`    ${masked(line)}`);
        }
    }
    if (e.type === 'assistant')
      for (const part of e.message?.content ?? [])
        if (part.type === 'tool_use') {
          const input = part.input ?? {};
          const what = input.command ?? input.file_path ?? input.skill ?? JSON.stringify(input);
          console.log(`  tool call: ${part.name} ${masked(what).split(/\r?\n/)[0].slice(0, 200)}`);
        }
    if (e.type === 'user')
      for (const part of e.message?.content ?? [])
        if (part.type === 'tool_result') {
          const first = masked(textOf(part.content)).split(/\r?\n/)[0];
          console.log(`  tool result${part.is_error ? ' (error)' : ''}: ${first}`);
        }
    if (e.type === 'result') {
      const u = e.usage ?? {};
      console.log(
        `  usage: ${u.input_tokens} in, ${u.cache_creation_input_tokens} cache written, ${u.cache_read_input_tokens} cache read, ${u.output_tokens} out; ${e.total_cost_usd} USD at API prices; ${e.num_turns} turns`
      );
      console.log(`  reply: ${masked(e.result ?? '').split(/\r?\n/)[0]}`);
    }
  }
  if (!events.length) console.log(masked(result.out).trim().split(/\r?\n/).slice(0, 5).join('\n'));
  if (cwd) console.log(`  ${GATE_FILE} ${existsSync(join(cwd, GATE_FILE)) ? 'exists' : 'absent'}`);
};
