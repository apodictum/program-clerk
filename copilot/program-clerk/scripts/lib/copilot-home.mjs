// Copilot CLI's own folder, where each session has one of its name, with its log in it.

import {
  closeSync,
  existsSync,
  fstatSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  statSync
} from 'node:fs';
import {join} from 'node:path';
import {homeFolderOf} from './home-folder.mjs';
import {processAbove} from './process-above.mjs';

const LIVE_MS = 3600_000;

export const copilotHomeOf = env => env.COPILOT_HOME || join(homeFolderOf(env), '.copilot');

export const sessionsDirOf = env => join(copilotHomeOf(env), 'session-state');

const BLOCK_BYTES = 1_048_576;

/** Whether a file holds `text`, looked for from its end, `block` bytes at a time; no where it can't be opened. */
export const hasText = (file, text, block = BLOCK_BYTES) => {
  let fd;
  try {
    fd = openSync(file, 'r');
  } catch {
    return false;
  }
  try {
    const {size} = fstatSync(fd);
    // How far a match that starts in a block can reach into the next.
    const over = Buffer.byteLength(text) - 1;
    const bytes = Buffer.alloc(Math.min(size, block + over));
    for (let start = size; start > 0;) {
      const end = Math.min(size, start + over);
      start = Math.max(0, start - block);
      if (bytes.subarray(0, readSync(fd, bytes, 0, end - start, start)).includes(text)) return true;
    }
    return false;
  } finally {
    closeSync(fd);
  }
};

// A long log goes on in a new `events.jsonl`, and the file before it stays beside it under a number.
const LOG = /^events(?:\.\d+)?\.jsonl$/;

const logsIn = folder =>
  readdirSync(folder)
    .filter(name => LOG.test(name))
    .sort()
    .reverse()
    .map(name => join(folder, name));

const roots = new Map();

/**
 * The session an id belongs to. Copilot gives an agent two ids, one its hooks name and one its shell
 * does, and no folder: the log of the session it works for holds both. An id no live log holds stands
 * for itself.
 */
export const copilotSessionOf = (id, env = process.env, now = Date.now()) => {
  const dir = sessionsDirOf(env);
  if (!id || existsSync(join(dir, id))) return id;
  const key = dir + '\t' + id;
  if (roots.has(key)) return roots.get(key);
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return id;
  }
  const live = names.flatMap(name => {
    try {
      const changed = statSync(join(dir, name, 'events.jsonl')).mtimeMs;
      return now - changed < LIVE_MS ? [{name, changed}] : [];
    } catch {
      return [];
    }
  });
  // An agent at work wrote among the last rows of its session's log.
  const root = live
    .toSorted((a, b) => b.changed - a.changed)
    .find(({name}) => logsIn(join(dir, name)).some(file => hasText(file, `"${id}"`)))?.name;
  if (root === undefined) return id;
  roots.set(key, root);
  return root;
};

// Other clients of its runtime, VS Code's among them, keep their sessions there too.
const isCli = folder => {
  try {
    return /^client_name: github\/cli$/m.test(readFileSync(join(folder, 'workspace.yaml'), 'utf8'));
  } catch {
    return false;
  }
};

const READ =
  /"type":"(?:user\.message|system\.message|session\.(?:resume|permissions_changed|mode_changed))"/;

const rowsOf = file => {
  try {
    return readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .filter(line => READ.test(line))
      .map(line => JSON.parse(line))
      .filter(row => !row.agentId);
  } catch {
    return [];
  }
};

// A run with no one there can go on with a session that a person began, and a person with its.
const runsOf = rows => {
  const runs = [[]];
  for (const row of rows) {
    if (row.type === 'session.resume') runs.push([]);
    runs.at(-1).push(row);
  }
  return runs;
};

const isMessage = ({type, agentId, data}) =>
  type === 'user.message' &&
  !agentId &&
  !data.source &&
  !data.agentAuthored &&
  !data.isAutopilotContinuation;

// One sent while Copilot works joins a run that another message started, and has no id of its own.
const isMeanwhile = ({data}) => data.delivery === 'steering' || data.delivery === 'queued';

const isHeadless = ({type, agentId, data}) =>
  type === 'system.message' &&
  !agentId &&
  String(data.content ?? '').includes('non-interactive mode');

/**
 * The messages a person typed, among a log's rows. No row says that no one is there, so two signs must
 * both say that someone is: the terminal gives the person's message an id, and the system's prompt
 * doesn't name the other mode.
 */
export const typedIn = rows =>
  runsOf(rows).flatMap(run => {
    if (run.some(isHeadless)) return [];
    let typed = false;
    return run.filter(isMessage).filter(row => {
      if (!isMeanwhile(row)) typed = Boolean(row.data.clientTurnId);
      return typed;
    });
  });

/**
 * Whether Copilot CLI would put a question to the person in this session now, as its log says. With no
 * one there, and in autopilot, it takes a hook's question for a refusal, and in allow-all mode it asks
 * none of its own. With either sign that someone is there gone, the answer is no, which leaves the
 * questions to Copilot.
 */
export const canAsk = (session, env = process.env) => {
  const folder = join(sessionsDirOf(env), session);
  const rows = rowsOf(join(folder, 'events.jsonl'));
  const last = type => rows.findLast(row => row.type === type)?.data ?? {};
  const run = runsOf(rows).at(-1);
  const sent = run.findLast(isMessage);
  const prompt = rows.findLast(row => row.type === 'system.message');
  const {allowAllPermissionMode = 'off'} = last('session.permissions_changed');
  return (
    sent !== undefined &&
    typedIn(run).includes(sent) &&
    Boolean(prompt?.data.content) &&
    !isHeadless(prompt) &&
    allowAllPermissionMode === 'off' &&
    last('session.mode_changed').newMode !== 'autopilot' &&
    isCli(folder)
  );
};

// A list of rules on other programs than `node`, to its end.
const OTHER = String.raw`shell\((?!\S*node)[\w./-]+(?:[\s:][^()]*)?\)`;
const OTHERS = new RegExp(String.raw`^${OTHER}(?:[,\s]\s*${OTHER})*\s*(?:$|-)`);

/**
 * Whether Copilot was started with a `--deny-tool` that could name the plugin's scripts or its agents'
 * files: a hook's answer goes past that flag, and past none of an organization's rules. Where nothing can
 * tell, the answer is yes.
 */
export const yieldsInCopilot = above => {
  const cli = processAbove(args => /(?:^|\/)copilot(?:\s|$)/.test(args), above);
  if (cli === null) return true;
  const [, ...denied] = cli.args.split(/\s--deny-tool[=\s]\s*/);
  return denied.some(rules => !OTHERS.test(rules));
};
