// Inside codex.sh's container: a skill whole, in a signed-in Codex, on a stand-in API that keeps what it
// writes. STAGE=reflect reads three made-up sessions, in the form Codex writes. STAGE=sweep settles the
// suggestions below. STAGE=wrap picks the project up, works, wraps, and picks it up again.

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {fakeServer} from '../fake-server.mjs';
import {CODEX, TRUST, getCodex, install, signedHome} from './codex-home.mjs';
import {cut, makeSandbox, pluginTree, pointMcpAt, saveKey, session} from './setup.mjs';
import {skillsRun} from './skills-run.mjs';
import {FILLER, PROJECT, TALKS, kept, routes, showFiled} from './skills-stand-in.mjs';

const {STAGE} = process.env;
const PROMPTS = {reflect: '$program-clerk:pc reflect', sweep: '$program-clerk:sweep'};
const PROMPT = process.env.PROMPT || PROMPTS[STAGE];
const DAY = 864e5;

const api = await fakeServer(routes);

getCodex();
const tree = pluginTree(process.env.REF);
pointMcpAt(tree, `${api.base}/mcp`);
const cwd = makeSandbox(PROJECT);
const home = signedHome('skills');
install(home, tree, 'program-clerk@program-clerk');
saveKey('fake-key');
// Codex's default limits in a folder the person trusts, with the one rule they save at the first
// question: `codex exec` can ask nothing. STAGE=limits shows the question.
appendFileSync(join(home, 'config.toml'), `\n[projects."${cwd}"]\ntrust_level = "trusted"\n`);
const launcher = join(homedir(), '.local', 'state', 'program-clerk', 'run.mjs');
mkdirSync(join(home, 'rules'));
writeFileSync(
  join(home, 'rules', 'default.rules'),
  `prefix_rule(pattern=["node", "${launcher}"], decision="allow")\n`
);

for (const [i, [ago, turns]] of STAGE === 'sweep' ? [] : TALKS.entries()) {
  const id = `01a26d54-0000-7000-8000-00000000000${i + 1}`;
  const began = Date.now() - ago * DAY;
  const at = n => new Date(began + n * 5000).toISOString();
  const ids = {UserMessage: {client_id: randomUUID()}};
  const item = (n, type, kind, text) => ({
    timestamp: at(n),
    type: 'event_msg',
    payload: {
      type: 'item_completed',
      item: {type, content: [{type: kind, text}], ...ids[type]}
    }
  });
  const all = [...FILLER, ...turns];
  const rows = [
    {
      timestamp: at(0),
      type: 'session_meta',
      payload: {
        id,
        session_id: id,
        timestamp: at(0),
        cwd,
        source: 'vscode',
        originator: 'codex-tui'
      }
    },
    ...all.flatMap(([agent, person], n) => [
      item(2 * n + 1, 'AgentMessage', 'Text', agent),
      item(2 * n + 2, 'UserMessage', 'text', person)
    ])
  ];
  const folder = join(home, 'sessions', ...at(0).slice(0, 10).split('-'));
  mkdirSync(folder, {recursive: true});
  const file = join(folder, `rollout-${at(0).slice(0, 19).replace(/:/g, '-')}-${id}.jsonl`);
  writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  utimesSync(file, new Date(began + 3600_000), new Date(began + 3600_000));
}

const last = join(home, 'last-message.txt');
const ask = async prompt => {
  const {code, signal, out} = await session(
    ['exec', '--color', 'never', '-o', last, ...TRUST, prompt],
    {cwd, command: CODEX, cap: 900_000, env: {CODEX_HOME: home, PROGRAM_CLERK_URL: api.base}}
  );
  return {code, signal, out: existsSync(last) ? readFileSync(last, 'utf8') : cut(out, 3000)};
};

if (kept)
  await skillsRun({
    label: 'Codex',
    skill: name => `program-clerk:${name}`,
    ask,
    api,
    store: kept.store,
    masked: text => text,
    cwd
  });
else {
  console.log(`\n== codex exec ${JSON.stringify(PROMPT)}`);
  const {code, signal, out} = await ask(PROMPT);
  console.log(`  ${signal ?? `exit ${code}`}`);
  console.log(out.trim());
}

showFiled();

console.log('\n== what each of its agents did');
const started = readdirSync(join(home, 'sessions'), {recursive: true})
  .map(String)
  .filter(name => name.endsWith('.jsonl') && !name.includes('01a26d54-0000'));
for (const name of started) {
  const rows = readFileSync(join(home, 'sessions', name), 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map(line => JSON.parse(line));
  const {source, agent_path: path} = rows[0].payload;
  const usage = rows.filter(row => row.type === 'token_usage_record').map(row => row.payload);
  const sum = field => usage.reduce((total, {usage: u}) => total + (u[field] ?? 0), 0);
  const models = [...new Set(usage.map(u => u.model))].join(', ');
  console.log(
    `  ${path ?? source}: ${models}, ${usage.length} answers, ${sum('input_tokens')} tokens read (${sum('cached_input_tokens')} cached), ${sum('output_tokens')} written`
  );
  for (const {type, payload} of rows) {
    if (type !== 'response_item' || !/_call$/.test(payload?.type ?? '')) continue;
    const what = payload.arguments ?? payload.input ?? '';
    console.log(`    ${payload.name ?? payload.type} ${cut(what.replace(/\s+/g, ' '), 260)}`);
  }
}
await api.close();
