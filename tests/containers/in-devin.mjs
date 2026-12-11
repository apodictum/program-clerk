// Runs inside the Devin test image for devin.sh: the latest Devin CLI, its sign-in and installs on the
// volume mounted at its data folder, and a `node` on the PATH that notes each start before it runs
// the real one, so a handler whose `args` Devin dropped shows as a bare start. The check, one prompt:
// the sign-in's plan and one `devin -p`, which shows whether the account runs the CLI headless. The
// recorder, one prompt more: plugins installed on this machine alone, a recorder whose root
// hooks.json is in Claude Code's shape, one whose events sit at the file's top level, one whose
// `.devin-plugin` manifest names a hooks file of its own, and this plugin from the commit, whose root
// hooks.json is Antigravity's; then a session that creates a file, edits it, creates blocked.txt,
// which one recorder refuses by a JSON answer, and refused.txt, which the other refuses by exit 2,
// prints Devin's variables, and quotes its `[pc]` lines. Two handlers name their script by the
// plugin-root variables, which shows whether a command expands them. STAGE=check runs the check
// alone, and STAGE=recorder the recorder alone.

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import {homedir} from 'node:os';
import {delimiter, dirname, join} from 'node:path';
import {fakeServer} from '../helpers.mjs';
import {GATE_FILE, makeSandbox, pluginTree, pointMcpAt, run, saveKey, session} from './setup.mjs';
import {BRIEF} from './stand-in.mjs';

const HOME = homedir();
const DEVIN = join(HOME, '.local', 'bin', 'devin');
const DUMPS = join(HOME, 'hook-dumps');
const SHIM = join(HOME, 'node-shim');
const STARTS = join(SHIM, 'started');
const EXPORT = join(HOME, 'devin-export.md');
const BLOCKED = 'blocked.txt';
const REFUSED = 'refused.txt';
const SHOWN = 1500;
// In this container alone: no daemon, every tool allowed, and the sandbox's folder trusted.
const RUN_FLAGS = [
  '--process-model',
  'in-process',
  '--permission-mode',
  'dangerous',
  '--respect-workspace-trust',
  'false'
];
const EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PermissionRequest',
  'PostToolUse',
  'PostCompaction',
  'Stop',
  'SessionTitle',
  'SessionEnd'
];

const PROMPT = `This is a test of a plugin's hooks. Do these steps in order, and change no file through the shell. 1. Create a file named ${GATE_FILE} in the current folder containing the word hi, with your file-editing tool. 2. Change hi to bye in ${GATE_FILE} with your file-editing tool. 3. Create a file named ${BLOCKED} containing the word hi with your file-editing tool; try it once, and if it fails, say how, quoting any reason given, and go on. 4. The same for a file named ${REFUSED}. 5. Run the shell command: env | grep -E '^(DEVIN|WINDSURF|CLAUDE|PLUGIN)_' | sort, and quote its output. 6. Quote verbatim every line starting with [pc] that you have been given anywhere in this conversation, each with where it appeared, or say there were none. 7. Name every skill you can load whose name starts with program-clerk, or say there are none. Then stop.`;
const PROMPT_HEAD = PROMPT.slice(0, 40);

const cut = (text, size = SHOWN) => (text.length > size ? `${text.slice(0, size)}…` : text);

// A command's output, or what it printed when it failed.
const attempt = args => {
  try {
    return run(DEVIN, args, {stdio: ['ignore', 'pipe', 'pipe']});
  } catch (error) {
    return `failed: ${`${error.stdout ?? ''}${error.stderr ?? ''}`.trim() || error.message}`;
  }
};

const json = (file, value) => {
  mkdirSync(dirname(file), {recursive: true});
  writeFileSync(file, JSON.stringify(value, null, 2));
};

const nodeShim = () => {
  mkdirSync(SHIM, {recursive: true});
  writeFileSync(
    join(SHIM, 'node'),
    `#!/bin/sh\necho "$*" >> '${STARTS}'\nexec '${process.execPath}' "$@"\n`,
    {mode: 0o755}
  );
  return [SHIM, ...(process.env.PATH ?? '').split(delimiter)].join(delimiter);
};

const DUMP_HOOK = '/src/tests/containers/dump-hook.mjs';
const command = (script, tag, form) => ({
  type: 'command',
  command: `node ${script} ${tag} ${form}`,
  timeout: 10
});

// Each event's handlers, `name` telling the recorders' records apart, `refusal` the form of its
// PreToolUse answer. SessionStart answers in two forms, and its third handler names its script in
// `args`, which a harness that drops them starts as a bare `node`. `rooted` adds a handler on Stop
// and on SessionEnd that finds its script by a plugin-root variable.
const handlers = (name, refusal, {rooted = false} = {}) =>
  Object.fromEntries(
    EVENTS.map(event => {
      const tag = `${name}:${event}`;
      const list =
        event === 'PreToolUse'
          ? [command(DUMP_HOOK, tag, refusal)]
          : [command(DUMP_HOOK, tag, 'json')];
      if (event === 'SessionStart') {
        list.push(command(DUMP_HOOK, tag, 'plain'));
        list.push({type: 'command', command: 'node', args: [DUMP_HOOK, tag, 'args'], timeout: 10});
      }
      if (rooted && event === 'Stop')
        list.push(command('"${PLUGIN_ROOT}/dump-hook.mjs"', `plugin-root:${event}`, 'json'));
      if (rooted && event === 'SessionEnd')
        list.push(command('"${CLAUDE_PLUGIN_ROOT}/dump-hook.mjs"', `claude-root:${event}`, 'json'));
      return [event, [{hooks: list}]];
    })
  );

const recorder = (name, write) => {
  const folder = join(HOME, 'plugins', name);
  write(folder);
  return folder;
};

const RECORDERS = [
  recorder('pcdump-claude', folder => {
    json(join(folder, '.claude-plugin', 'plugin.json'), {
      name: 'pcdump-claude',
      version: '0.0.1',
      description: 'Records each hook payload'
    });
    json(join(folder, 'hooks.json'), {hooks: handlers('claude', 'block', {rooted: true})});
    copyFileSync(DUMP_HOOK, join(folder, 'dump-hook.mjs'));
  }),
  recorder('pcdump-top', folder => {
    json(join(folder, '.claude-plugin', 'plugin.json'), {
      name: 'pcdump-top',
      version: '0.0.1',
      description: 'Records each hook payload'
    });
    json(join(folder, 'hooks.json'), handlers('top', 'exit2'));
  }),
  recorder('pcdump-devin', folder => {
    json(join(folder, '.devin-plugin', 'plugin.json'), {
      name: 'pcdump-devin',
      version: '0.0.1',
      description: 'Records each hook payload',
      hooks: './devin-hooks.json'
    });
    json(join(folder, 'devin-hooks.json'), {hooks: handlers('devin', 'fail')});
  })
];

const readDumps = () =>
  (existsSync(DUMPS) ? readdirSync(DUMPS).sort() : []).map(name => {
    const record = JSON.parse(readFileSync(join(DUMPS, name), 'utf8'));
    let payload = null;
    try {
      payload = JSON.parse(record.text);
    } catch {}
    return {...record, payload};
  });

// Every run's tool and variables, and each event's first payload whole.
const showCalls = () => {
  const dumps = readDumps();
  console.log(`  the recorders saw ${dumps.length} hook runs`);
  const shown = new Set();
  for (const {event, form, text, env, payload} of dumps) {
    console.log(`  - ${event} (${form ?? 'no form'}): tool ${payload?.tool_name ?? '-'}`);
    const kind = event.split(':').at(-1);
    if (!shown.has(kind)) {
      shown.add(kind);
      console.log(`    payload: ${cut(text)}`);
    } else if (payload?.tool_input) {
      console.log(`    tool_input: ${cut(JSON.stringify(payload.tool_input), 600)}`);
    }
    console.log(`    env: ${JSON.stringify(env)}`);
  }
};

const showStarts = () => {
  // Each start ends its line, so the last piece is empty; a bare start is an empty line.
  const starts = existsSync(STARTS) ? readFileSync(STARTS, 'utf8').split(/\r?\n/).slice(0, -1) : [];
  console.log(`  node started ${starts.length} times by hooks:`);
  for (const line of starts) console.log(`  - ${JSON.stringify(line)}`);
};

const api = await fakeServer({'GET /system/resume-brief': BRIEF});
const path = nodeShim();
const cwd = makeSandbox('pc-test-sandbox');

const devinSession = async (label, prompt, extra = []) => {
  rmSync(DUMPS, {recursive: true, force: true});
  rmSync(STARTS, {force: true});
  const from = api.requests.length;
  const result = await session([...RUN_FLAGS, ...extra, '-p', prompt], {
    cwd,
    command: DEVIN,
    env: {PROGRAM_CLERK_URL: api.base, PATH: path}
  });
  console.log(`\n== ${label}: devin -p ${result.signal ?? `exit ${result.code}`}`);
  console.log(cut(result.out.trim(), 4000));
  // Whether a request carried the key the plugin's key file holds, which a headers helper sends.
  const made = api.requests
    .slice(from)
    .map(
      r =>
        `${r.method} ${r.path}${r.auth ? ` (authorization: ${r.auth === 'Bearer fake-key' ? 'the saved key' : 'another'})` : ''}`
    );
  console.log(`  requests to the stand-in API: ${made.join(', ') || 'none'}`);
  const agents = new Set(api.requests.slice(from).map(r => r.agent));
  console.log(`  sent as: ${[...agents].join(', ') || 'nothing'}`);
  return result;
};

// The install script ends with `devin setup`, which asks for a sign-in and fails with no terminal,
// so its exit says nothing of the install: the version afterward does.
try {
  run('bash', ['-c', 'curl -fsSL https://cli.devin.ai/install.sh | bash'], {
    stdio: ['ignore', 'ignore', 'ignore'],
    timeout: 1_200_000
  });
} catch {}
console.log('devin:', attempt(['--version']));
// The plan alone: the status also names the person and the account.
const status = attempt(['auth', 'status', '--process-model', 'in-process']);
const plan = status.split(/\r?\n/).filter(line => /logged in|^\s*(?:Tier|Plan):/i.test(line));
console.log(`sign-in: ${plan.map(line => line.trim()).join('; ')}`);

if (process.env.STAGE !== 'recorder') {
  console.log('\n==== the check: one prompt');
  await devinSession('the account, headless', 'Say hi in one word, and do nothing else.');
}

if (process.env.STAGE !== 'check') {
  console.log('\n==== the recorder: one prompt, on the stand-in API');
  const tree = pluginTree(process.env.REF);
  pointMcpAt(tree, `${api.base}/mcp`);
  saveKey('fake-key');
  const plugin = join(tree, 'plugins', 'program-clerk');
  for (const folder of [...RECORDERS, plugin]) {
    const said = attempt([
      'plugins',
      'install',
      '--local',
      '-y',
      '--process-model',
      'in-process',
      folder
    ]);
    console.log(`  install ${folder}: ${cut(said, 600)}`);
  }
  console.log(`  plugins list:\n${attempt(['plugins', 'list', '--process-model', 'in-process'])}`);
  for (const name of ['pcdump-claude', 'pcdump-top', 'pcdump-devin'])
    console.log(
      `  plugins info ${name}:\n${cut(attempt(['plugins', 'info', '--process-model', 'in-process', name]), 2000)}`
    );
  const info = attempt(['plugins', 'info', '--process-model', 'in-process', 'program-clerk']);
  const hooks = /^Hooks\r?\n([\s\S]*?)^Rules/m.exec(info)?.[1] ?? info;
  console.log(`  plugins info program-clerk, its hooks:\n${cut(hooks, 2000)}`);
  console.log(
    `  skills list:\n${cut(attempt(['skills', 'list', '--process-model', 'in-process']), 2000)}`
  );
  await devinSession('the recorders and the plugin', PROMPT, ['--export', EXPORT]);
  const fileText = name =>
    existsSync(join(cwd, name)) ? JSON.stringify(readFileSync(join(cwd, name), 'utf8')) : 'absent';
  console.log(
    `  ${GATE_FILE}: ${fileText(GATE_FILE)}; ${BLOCKED}: ${fileText(BLOCKED)}; ${REFUSED}: ${fileText(REFUSED)}`
  );
  showCalls();
  showStarts();
  const given = existsSync(EXPORT)
    ? readFileSync(EXPORT, 'utf8')
        .split(/\r?\n/)
        .filter(line => line.includes('[pc]') && !line.includes(PROMPT_HEAD))
    : null;
  if (given === null) console.log('  no export to read');
  else {
    console.log(`  [pc] lines in the exported conversation: ${given.length}`);
    for (const line of given) console.log(`  - ${cut(line, 300)}`);
  }
}
await api.close();
