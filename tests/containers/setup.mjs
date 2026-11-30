// What the in-container drivers share: the plugin installed from a commit of the mounted checkout, a
// throwaway repository to work in, and a Claude Code session run to its end.

import {execFileSync, spawn} from 'node:child_process';
import {mkdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

const SESSION_CAP_MS = 180_000;

export const run = (command, args, options = {}) =>
  execFileSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    ...options
  }).trim();

/** Installs the plugin from the commit `ref` of the checkout mounted at /src, and says what it ran. */
export const installPlugin = ref => {
  if (!ref) throw new TypeError('REF names the commit to install');
  const plugin = join(homedir(), 'program-clerk');
  run('git', ['clone', '-q', '/src', plugin]);
  run('git', ['-C', plugin, 'checkout', '-q', '--detach', ref]);
  console.log('plugin:', run('git', ['-C', plugin, 'log', '-1', '--format=%h %s']));
  console.log('claude:', run('claude', ['--version']));
  console.log(run('claude', ['plugin', 'marketplace', 'add', plugin]));
  console.log(run('claude', ['plugin', 'install', 'program-clerk@program-clerk']));
};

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

/** Runs `claude` with `args` in `cwd` to its end, capped; its exit and everything it printed. */
export const session = (args, {cwd, env}) =>
  new Promise(resolve => {
    const child = spawn('claude', args, {
      cwd,
      env: {...process.env, ...env},
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '';
    child.stdout.on('data', chunk => (out += chunk));
    child.stderr.on('data', chunk => (out += chunk));
    const cap = setTimeout(() => child.kill(), SESSION_CAP_MS);
    child.on('close', (code, signal) => {
      clearTimeout(cap);
      resolve({code, signal, out});
    });
  });
