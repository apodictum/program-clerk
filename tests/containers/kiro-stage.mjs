// What the stages in Kiro's CLI share: the Power under test, installed, with a made-up key, and the
// terminal it runs in, where every question that Kiro puts is counted and answered with its first choice,
// which allows that call alone.

import {existsSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {isIdle} from '../../plugins/program-clerk/scripts/lib/sessions/kiro.mjs';
import {fakeServer} from '../fake-server.mjs';
import {cut, makeSandbox, pluginTree, pointBridgeAt, run, saveKey} from './setup.mjs';
import {mcpStandIn} from './stand-in.mjs';
import {terminal} from './terminal.mjs';

export const KIRO = join(homedir(), '.local', 'bin', 'kiro-cli');
export const MODEL = process.env.MODEL || 'qwen3-coder-next';
/** The last words of the plugin's one question. */
export const OURS = /Type yes or no\W*$/;
const CAP_MS = 1500_000;
const QUIET_MS = 15_000;

// The installer downloads with a curl of its own, which would wait out a stall for ever.
const CURLRC = ['connect-timeout = 20', 'speed-limit = 1024', 'speed-time = 30', 'retry = 3', ''];

export const installKiro = () => {
  writeFileSync(join(homedir(), '.curlrc'), CURLRC.join('\n'));
  run('bash', ['-c', 'curl -fsSL https://cli.kiro.dev/install | bash -s -- --no-modify-path'], {
    timeout: 900_000
  });
  console.log('kiro-cli:', run(KIRO, ['--version']));
};

// ── Kiro's own record ───────────────────────────────────────────────────

export const ROOT = join(homedir(), '.kiro', 'sessions');
const rowsIn = file =>
  readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .flatMap(line => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
/** The rows of the agents that an agent started, which Kiro keeps in that one's folder, a list each. */
export const nestedIn = ({id}) =>
  readdirSync(ROOT)
    .map(workspace => join(ROOT, workspace, id, 'sub-executions'))
    .filter(existsSync)
    .flatMap(folder => readdirSync(folder).map(name => rowsIn(join(folder, name))));
/** What Kiro asked the person about in these rows: a command, or a file's path. */
export const askedIn = rows =>
  rows
    .filter(({payload}) => payload?.type === 'pending_interaction')
    .map(({payload: {question, _meta}}) => String(_meta?.kiro?.consent?.resource ?? question));

/** Each session Kiro keeps, the newest first, with its rows. */
export const kiroSessions = () =>
  readdirSync(ROOT)
    .filter(workspace => workspace !== 'cli' && workspace !== 'made-up')
    .flatMap(workspace => readdirSync(join(ROOT, workspace)).map(id => join(ROOT, workspace, id)))
    .filter(folder => existsSync(join(folder, 'messages.jsonl')))
    .map(folder => ({
      ...JSON.parse(readFileSync(join(folder, 'session.json'), 'utf8')),
      rows: readFileSync(join(folder, 'messages.jsonl'), 'utf8')
        .split(/\r?\n/)
        .filter(Boolean)
        .map(line => JSON.parse(line))
    }))
    .toSorted((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
export const newest = () => kiroSessions().find(({parentSessionId}) => !parentSessionId);
export const lastSaid = ({rows}) =>
  rows.findLast(({payload}) => payload.type === 'assistant')?.payload.content ?? '';

// ── a session, its questions answered ───────────────────────────────────

/** The Power of the commit or the tree under test, in a checkout of `project`, over `routes`. */
export const kiroStage = async (project, routes) => {
  installKiro();
  console.log('the model:', MODEL);
  const pkg = join(pluginTree(process.env.REF), 'agent-plugins', 'program-clerk');
  const mcp = await mcpStandIn('fake-key', {served: true});
  pointBridgeAt(pkg, mcp.url);
  saveKey('fake-key');
  console.log(cut(run(KIRO, ['powers', 'install', pkg]), 200));
  const cwd = makeSandbox(project);
  const api = await fakeServer(routes);
  const env = {PROGRAM_CLERK_URL: api.base, TERM: 'xterm-256color', LANG: 'C.UTF-8'};
  let failed = 0;

  const tui = terminal();
  const QUESTION = /❯ (?:Allow once|\(a\) Approve all pending)/;
  const kindOf = screen => {
    if (/\(a\) Approve all pending/.test(screen)) return "an agent's call";
    if (/power → /.test(screen)) return "the Power's skill or tool";
    if (/shell → /.test(screen))
      return /shell → node "?[^"\s]*program-clerk/.test(screen) ? 'a script' : 'another command';
    if (/fs_read → /.test(screen)) return 'a file read';
    return /fs_write → /.test(screen) ? 'a file written' : 'something else';
  };

  const open = async (...flags) => {
    tui.start([KIRO, 'chat', '--v3', ...flags, '--model', MODEL], {cwd, env});
    const started = Date.now();
    while (
      !/ask a question|Trust, continue|Yes, I accept/.test(tui.screen()) &&
      Date.now() - started < 90_000
    )
      await sleep(500);
    await sleep(1500);
    if (/Trust, continue/.test(tui.screen())) tui.press('Enter');
    await sleep(4000);
  };

  /** Waits for the turn's end, its agents' too, and answers what Kiro asks meanwhile. */
  const turn = async (text, asked) => {
    const started = Date.now();
    const before = newest();
    await tui.enter(text);
    let seen = '';
    let changed = Date.now();
    while (Date.now() - started < CAP_MS) {
      await sleep(1000);
      const screen = tui.screen();
      if (QUESTION.test(screen)) {
        asked.push(kindOf(screen.split(/\r?\n/).slice(-16).join('\n')));
        console.log(`  question ${asked.length}, ${asked.at(-1)}:`);
        console.log(screen.split(/\r?\n/).slice(-12).join('\n').replace(/^/gm, '    '));
        tui.press('Enter');
        changed = Date.now();
        await sleep(1500);
        continue;
      }
      const now = kiroSessions()
        .map(({id, rows}) => id + rows.length)
        .join();
      if (now !== seen) [seen, changed] = [now, Date.now()];
      const own = newest();
      // Kiro makes a session's folder at its first message.
      const isNew = own && (own.id !== before?.id || own.rows.length > before.rows.length);
      if (!isNew || Date.now() - changed < QUIET_MS) continue;
      if (isIdle(own.id, process.env)) return lastSaid(own);
    }
    return null;
  };

  return {
    cwd,
    api,
    env,
    mcp,
    tui,
    open,
    turn,
    check: (ok, what, seen = '') => {
      if (!ok) ++failed;
      console.log(`  ${ok ? 'ok' : 'NOT OK'}: ${what}${ok || !seen ? '' : `\n${seen}`}`);
    },
    finish: async () => {
      mcp.close();
      await api.close();
      console.log(failed ? `\n${failed} checks failed` : '\nevery check passed');
      process.exit(failed ? 1 : 0);
    }
  };
};
