// Starts the GitHub Copilot app on a virtual display, and talks to it by the socket its window uses.

import {execFileSync, spawn} from 'node:child_process';
import {cpSync, existsSync, readFileSync, readdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';

const HOME = homedir();
export const APP_HOME = join(HOME, '.copilot');
const RUN = join(APP_HOME, 'run');
const CLI = join(HOME, '.cache', 'copilot-sdk', 'cli');
const SIGNED_IN = join(HOME, 'signed-in');
const START_CAP_MS = 60_000;
const ANSWER_CAP_MS = 30_000;

// The account is in the app's database, and its token in the keyring.
const KEPT = [
  [APP_HOME, join(SIGNED_IN, 'copilot')],
  [join(HOME, '.local', 'share', 'keyrings'), join(SIGNED_IN, 'keyrings')]
];
const copied = {recursive: true, filter: path => !/[/](logs|run)$|\.lock$/.test(path)};
export const keepSignIn = () => KEPT.forEach(([from, to]) => cpSync(from, to, copied));
export const restoreSignIn = () => {
  for (const [to, from] of KEPT) if (existsSync(from)) cpSync(from, to, copied);
};

const firstLine = name => readFileSync(join(RUN, name), 'utf8').split(/\r?\n/)[0].trim();

const until = async (what, capMs, read) => {
  for (const last = Date.now() + capMs; Date.now() < last; await sleep(200)) {
    const value = read();
    if (value) return value;
  }
  throw new Error(`${what}: nothing in ${capMs / 1000} s`);
};

const startDisplay = () => {
  const screen = spawn('Xvfb', [':99', '-screen', '0', '1400x900x24'], {stdio: 'ignore'});
  // The keyring's password: it holds a test's sign-in alone, and the volume is what guards it.
  execFileSync('gnome-keyring-daemon', ['--unlock', '--components=secrets'], {
    input: 'test',
    stdio: ['pipe', 'ignore', 'ignore']
  });
  return screen;
};

/** The Copilot CLI that the app brings and runs its sessions on. */
export const bundledCli = () =>
  until("the app's Copilot CLI", START_CAP_MS, () => {
    const versions = existsSync(CLI) ? readdirSync(CLI) : [];
    // The file that says the program is written whole.
    const ready = versions.find(version => existsSync(join(CLI, version, '.copilot-cli.ok')));
    return ready && join(CLI, ready, 'copilot');
  });

/** The app, running, with `env` beside this process's. */
export const openApp = async (env = {}) => {
  const screen = startDisplay();
  const app = spawn('github', [], {
    env: {
      ...process.env,
      DISPLAY: ':99',
      LIBGL_ALWAYS_SOFTWARE: '1',
      WEBKIT_DISABLE_COMPOSITING_MODE: '1',
      ...env
    },
    stdio: 'ignore'
  });
  await until("the app's socket", START_CAP_MS, () => existsSync(join(RUN, 'ws.token')));
  const ws = new WebSocket(
    `ws://127.0.0.1:${firstLine('ws.port')}/?token=${encodeURIComponent(firstLine('ws.token'))}`
  );
  const events = [];
  ws.onmessage = ({data}) => events.push(JSON.parse(data));
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error("the app's socket refused the connection"));
  });
  /** The first event from `from` on that `is` takes. */
  const event = (what, is, {from = 0, capMs = ANSWER_CAP_MS} = {}) =>
    until(what, capMs, () => events.slice(from).find(is));
  const send = message => ws.send(JSON.stringify(message));
  return {
    events,
    send,
    event,
    /** Sends a message, and gives the answer whose type is `answer`; an error of the app's throws. */
    ask: async (message, answer, options) => {
      const from = events.length;
      send(message);
      const found = await event(
        `${message.type}'s ${answer}`,
        ({type}) => type === answer || type === 'error' || type.endsWith('_failed'),
        {from, ...options}
      );
      if (found.type !== answer) throw new Error(`${message.type}: ${found.message}`);
      return found;
    },
    close: async () => {
      ws.close();
      app.kill();
      await new Promise(resolve => app.once('exit', resolve));
      screen.kill();
    }
  };
};

export const accountsOf = async app =>
  (await app.ask({type: 'list_accounts'}, 'accounts_list')).accounts;

/** A new session of the app's in `cwd`, on `model` of the provider `provider`. */
export const openSession = async (app, {cwd, model, provider}) => {
  const id = `open-${app.events.length}`;
  const {session_id} = await app.ask(
    {type: 'create_session', cwd, model, provider_id: provider, request_id: id},
    'session_created'
  );
  /** Sends `prompt`, approves what the app asks about, and gives the turn's questions and tool results. */
  const turn = async prompt => {
    const from = app.events.length;
    const own = () =>
      app.events
        .slice(from)
        .filter(e => e.type === 'session_event' && e.session_id === session_id)
        .map(e => e.event);
    const asked = new Map();
    app.send({type: 'send_message', session_id, prompt});
    await until(`the end of "${prompt}"`, ANSWER_CAP_MS, () => {
      for (const {type, data} of own()) {
        if (type !== 'permission.requested' || asked.has(data.requestId)) continue;
        asked.set(data.requestId, data.permissionRequest.kind);
        app.send({
          type: 'respond_to_permission',
          session_id,
          request_id: data.requestId,
          result: 'approved'
        });
      }
      return own().some(({type}) => type === 'session.idle');
    });
    const results = own().filter(({type}) => type === 'tool.execution_complete');
    return {
      asked: [...asked.values()],
      out: results.map(({data}) => JSON.stringify(data.result ?? data.error)).join('\n')
    };
  };
  return {
    turn,
    remove: () => app.send({type: 'delete_session', session_id})
  };
};
