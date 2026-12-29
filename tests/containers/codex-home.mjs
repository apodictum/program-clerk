// Codex in a container: the newest release, a home of its own for each run, and the sign-in the volume
// keeps.

import {copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {cut, run} from './setup.mjs';

const HOME = homedir();
export const CODEX = join(HOME, '.local', 'bin', 'codex');
const SIGNIN = join(HOME, 'codex-signin');
const AUTH = 'auth.json';

export const TRUST = ['--dangerously-bypass-hook-trust'];

export const getCodex = () => {
  const npm = ['install', '-g', '--prefix', join(HOME, '.local'), '@openai/codex'];
  console.log(run('npm', npm, {timeout: 600_000}).split(/\r?\n/).at(-1));
  console.log('codex:', run(CODEX, ['--version']));
};

/** A command's output, or what it printed when it failed. */
export const attempt = (home, args) => {
  try {
    return run(CODEX, args, {
      env: {...process.env, CODEX_HOME: home},
      stdio: ['pipe', 'pipe', 'pipe']
    });
  } catch (error) {
    return `failed: ${`${error.stdout ?? ''}${error.stderr ?? ''}`.trim() || error.message}`;
  }
};

export const install = (home, root, selector) => {
  console.log(
    `  marketplace add: ${cut(attempt(home, ['plugin', 'marketplace', 'add', root]), 300)}`
  );
  console.log(`  plugin add ${selector}: ${cut(attempt(home, ['plugin', 'add', selector]), 600)}`);
};

export const freshHome = name => {
  const home = join(HOME, `codex-${name}`);
  mkdirSync(home, {recursive: true, mode: 0o700});
  return home;
};

// A refreshed sign-in goes back to the volume, so the next home and the next run start from it.
let signedIn = null;
const keepSignIn = () => {
  if (signedIn === null) return;
  const now = readFileSync(join(signedIn, AUTH), 'utf8');
  if (now === readFileSync(join(SIGNIN, AUTH), 'utf8')) return;
  writeFileSync(join(SIGNIN, AUTH), now, {mode: 0o600});
  console.log('  the sign-in was refreshed, and saved back to the volume');
};
process.once('exit', keepSignIn);
// A signal ends Node with no `exit` event.
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(1));

/** A home signed in from the volume, which takes the sign-in back at the next one or as the run ends. */
export const signedHome = name => {
  if (!existsSync(join(SIGNIN, AUTH)))
    throw new Error(`no sign-in at ${join(SIGNIN, AUTH)}: run codex.sh's sign-in first`);
  keepSignIn();
  signedIn = freshHome(name);
  copyFileSync(join(SIGNIN, AUTH), join(signedIn, AUTH));
  return signedIn;
};
