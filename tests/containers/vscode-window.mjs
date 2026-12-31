// VS Code on a virtual display, driven by its debugging port: what a person sees, clicks, and types.

import {spawn} from 'node:child_process';
import {existsSync, mkdirSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';

const DATA = join(homedir(), 'vscode');
const PORT = 9222;
const SHOTS = '/shots';
const CAP_MS = 30_000;
const MODIFIERS = {Alt: 1, Ctrl: 2, Shift: 8};
const KEY_CODES = {Enter: 13, Escape: 27};

const SETTINGS = {
  'chat.agentHost.byokModels.enabled': true,
  'security.workspace.trust.enabled': false,
  'telemetry.telemetryLevel': 'off',
  'update.mode': 'none',
  'workbench.startupEditor': 'none'
};

export const until = async (what, read, capMs = CAP_MS) => {
  for (const last = Date.now() + capMs; Date.now() < last; await sleep(200)) {
    const value = await read();
    if (value) return value;
  }
  throw new Error(`${what}: not seen in ${capMs / 1000} s`);
};

// Run in the window: each text it shows, with the middle of where it is.
const shown = () =>
  [...globalThis.document.querySelectorAll('.monaco-workbench *')]
    .filter(element => !element.children.length && element.textContent.trim())
    .map(element => {
      const {x, y, width, height} = element.getBoundingClientRect();
      return {text: element.textContent.trim(), x: x + width / 2, y: y + height / 2, width};
    })
    .filter(({width}) => width > 0);

const pageOf = async () => {
  try {
    const pages = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
    return pages.find(({type, url}) => type === 'page' && url.includes('workbench'));
  } catch {
    return null;
  }
};

/** VS Code open on `cwd`, with the model `id` of the stand-in at `base` as one of the person's own. */
export const openWindow = async ({cwd, env, base, id}) => {
  mkdirSync(join(DATA, 'User'), {recursive: true});
  const json = (name, value) => writeFileSync(join(DATA, 'User', name), JSON.stringify(value));
  json('settings.json', SETTINGS);
  json('chatLanguageModels.json', [
    {
      name: 'stub',
      vendor: 'customendpoint',
      apiKey: 'x',
      apiType: 'responses',
      models: [
        {
          id,
          name: 'Stub',
          url: `${base}/responses`,
          toolCalling: true,
          vision: false,
          maxInputTokens: 200_000,
          maxOutputTokens: 32_000,
          statefulResponses: false
        }
      ]
    }
  ]);
  spawn('Xvfb', [':99', '-screen', '0', '1400x900x24'], {stdio: 'ignore'});
  await until('the display', () => existsSync('/tmp/.X11-unix/X99'));
  spawn(
    '/usr/share/code/code',
    [
      '--no-sandbox',
      '--disable-gpu',
      '--password-store=basic',
      '--skip-welcome',
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${DATA}`,
      cwd
    ],
    {env: {...process.env, ...env, DISPLAY: ':99'}, stdio: 'ignore'}
  );
  const page = await until("VS Code's window", pageOf);
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error("VS Code's window refused the connection"));
  });
  const waiting = new Map();
  ws.onmessage = ({data}) => {
    const {id: of, result} = JSON.parse(data);
    waiting.get(of)?.(result);
    waiting.delete(of);
  };
  let sent = 0;
  const send = (method, params = {}) =>
    new Promise(resolve => {
      waiting.set(++sent, resolve);
      ws.send(JSON.stringify({id: sent, method, params}));
    });
  const texts = async () => {
    const {result} = await send('Runtime.evaluate', {
      expression: `(${shown})()`,
      returnByValue: true
    });
    return result.value ?? [];
  };
  const press = async keys => {
    const parts = keys.split('+');
    const key = parts.pop();
    const event = {
      key,
      code: KEY_CODES[key] ? key : `Key${key.toUpperCase()}`,
      windowsVirtualKeyCode: KEY_CODES[key] ?? key.toUpperCase().charCodeAt(0),
      modifiers: parts.reduce((sum, name) => sum | MODIFIERS[name], 0)
    };
    const text = key === 'Enter' ? {text: '\r'} : {};
    await send('Input.dispatchKeyEvent', {type: 'keyDown', ...event, ...text});
    await send('Input.dispatchKeyEvent', {type: 'keyUp', ...event});
    await sleep(300);
  };
  const type = async text => {
    await send('Input.insertText', {text});
    await sleep(300);
  };
  /** Clicks what shows `text`, once it does. */
  const click = async (text, capMs) => {
    const {x, y} = await until(
      `"${text}" on the screen`,
      async () => (await texts()).find(one => one.text === text),
      capMs
    );
    for (const event of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', {type: event, x, y, button: 'left', clickCount: 1});
    }
    await sleep(300);
  };
  return {
    texts: async () => (await texts()).map(({text}) => text),
    press,
    type,
    click,
    /** Runs a command of the Command Palette by its name. */
    command: async name => {
      await press('Ctrl+Shift+P');
      await type(name);
      await sleep(700);
      await press('Enter');
      await sleep(700);
    },
    shot: async name => {
      if (!existsSync(SHOTS)) return;
      const {data} = await send('Page.captureScreenshot', {format: 'png'});
      writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
    }
  };
};
