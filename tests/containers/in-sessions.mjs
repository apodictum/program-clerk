// Inside sessions.sh's container: whose a checkout is between Claude Code's sessions, in its terminal
// interface, on a stand-in model. Nothing is handed over from an idle session here, as it is in the agents
// of `sessions-script.mjs`: the first session keeps the checkout until it ends.

import {existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {fakeServer} from '../fake-server.mjs';
import {installPlugin, makeSandbox, ownFiles, run} from './setup.mjs';
import {standInClaude} from './stand-in-claude.mjs';
import {BRIEF} from './stand-in.mjs';
import {terminal} from './terminal.mjs';

const CAP_MS = 60_000;
const READY = /❯|\? for shortcuts/;
const REFUSED = /Edit blocked/;
const OWN = /Edit blocked: .* keeps/;
const FLAGS = ['--permission-mode', 'acceptEdits', '--allowedTools', 'Bash(node:*)'];

const work = name => [
  ...Array.from({length: 3}, () => ({
    name: 'Bash',
    input: {command: 'node -e "setTimeout(() => {}, 7000)"', description: name}
  }))
];

let failed = 0;
const check = (ok, what, seen = '') => {
  if (!ok) ++failed;
  console.log(`  ${ok ? 'ok' : 'NOT OK'}: ${what}${ok || !seen ? '' : `\n${seen}`}`);
};

// Past the first-run screens: the theme, and whether the folder is trusted.
const settle = folders => {
  const file = join(homedir(), '.claude.json');
  const kept = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const trusted = folders.map(folder => [folder, {hasTrustDialogAccepted: true}]);
  writeFileSync(
    file,
    JSON.stringify({
      ...{...kept, hasCompletedOnboarding: true, theme: 'dark'},
      projects: {...kept.projects, ...Object.fromEntries(trusted)}
    })
  );
};

const until = async (isDone, cap = CAP_MS) => {
  const last = Date.now() + cap;
  while (!isDone() && Date.now() < last) await sleep(250);
  return isDone();
};

const scenario = async mode => {
  console.log(`\n== a lease per ${mode}`);
  const settings = {path: '_admin/settings.md', frontmatter: {leases: mode}};
  const api = await fakeServer({
    'GET /system/resume-brief': BRIEF,
    'POST /notes/query': ({json}) => ({
      body: {items: json?.folder === '_admin' ? [settings] : [], total: 0}
    })
  });
  const model = await standInClaude();
  const cwd = realpathSync(makeSandbox(`shop-${mode}`));
  const tree = `${cwd}-tree`;
  const clone = `${cwd}-clone`;
  run('git', ['worktree', 'add', '-q', tree, '-b', 'side'], {cwd});
  run('git', ['clone', '-q', cwd, clone]);
  const origin = run('git', ['remote', 'get-url', 'origin'], {cwd});
  run('git', ['remote', 'set-url', 'origin', origin], {cwd: clone});
  settle([cwd, tree, clone]);
  const own = join(homedir(), 'state', mode);
  mkdirSync(own, {recursive: true});
  const env = {
    ...model.env,
    ...{PROGRAM_CLERK_URL: api.base, PROGRAM_CLERK_KEY: 'fake-key'},
    ...{XDG_CACHE_HOME: join(own, 'cache'), XDG_STATE_HOME: join(own, 'state')},
    ...{TERM: 'xterm-256color', LANG: 'C.UTF-8'}
  };
  const holders = () => [...api.leases.values()].map(({holder}) => holder);
  const open = async (name, folder = cwd, theirs = env) => {
    const tui = terminal(`${mode}-${name}`);
    tui.start(['claude', ...FLAGS], {cwd: folder, env: theirs});
    const isReady = await until(() => READY.test(tui.screen()), 30_000);
    if (!isReady) check(false, `${name} opens`, tui.screen());
    await sleep(3000);
    return tui;
  };
  let files = 0;
  const edits = async (tui, folder = cwd, {path, file} = {}) => {
    const name = `file${++files}`;
    const at = file ?? join(folder, `${name}.txt`);
    model.steps.set(name, {name: 'Write', input: {file_path: path ?? at, content: name}});
    await tui.enter(`go ${name}`);
    const isOver = await until(() => model.outputs.has(name));
    await sleep(1500);
    return {done: existsSync(at), out: isOver ? model.outputs.get(name) : tui.screen()};
  };
  const goesThrough = async (tui, what, folder) => {
    const {done, out} = await edits(tui, folder);
    check(done, what, out);
  };
  const isRefused = async (tui, what, folder) => {
    const before = holders().join();
    const {done, out} = await edits(tui, folder);
    check(!done && REFUSED.test(out), what, out);
    check(holders().join() === before, 'and the lease stays', holders().join());
  };

  const shows = (tui, text, what) => {
    const seen = tui.screen();
    const isShown = seen.replace(/\s+/g, ' ').includes(text);
    check(isShown, what, seen);
    if (isShown) console.log(seen.replace(/^/gm, '    '));
  };
  const {PROGRAM_CLERK_KEY: _, ...keyless} = env;
  const bare = await open('bare', cwd, keyless);
  shows(bare, 'Type /pc pair to pair it.', 'with no key, the screen says how to pair the machine');
  bare.stop();

  const one = await open('one');
  check(!/Program Clerk: /.test(one.screen()), 'with nothing to do, it says nothing', one.screen());
  await goesThrough(one, 'the first session edits');
  for (const own of ownFiles('own', join('state', mode, 'state', 'program-clerk'))) {
    const {done, out} = await edits(one, cwd, own);
    check(!done && OWN.test(out), `not in the plugin's own folder, by ${own.path}`, out);
  }
  const [first] = holders();
  await one.enter('/clear');
  await sleep(4000);
  await goesThrough(one, 'after a /clear, the next one edits at once');
  check(
    holders().length === 1 && holders()[0] !== first,
    `the lease went from ${first} to ${holders().join()}`
  );

  const two = await open('two');
  shows(
    two,
    'holds this checkout, so edits here are refused.',
    'the second session says who holds it'
  );
  await isRefused(two, 'a second session is refused beside an idle one');
  model.steps.set('slow', work('slow'));
  await one.enter('go slow');
  await sleep(3000);
  await isRefused(two, 'and beside one at work');
  await until(() => model.outputs.has('slow'));
  await goesThrough(one, 'the first edits on');

  const side = await open('side', tree);
  await goesThrough(side, 'one in a linked worktree edits beside it', tree);
  side.stop();
  const other = await open('other', clone);
  if (mode === 'checkout') await goesThrough(other, 'so does one in another clone', clone);
  else await isRefused(other, 'one in another clone is refused', clone);
  other.stop();
  await sleep(3000);

  await one.enter('/exit');
  await sleep(4000);
  await goesThrough(two, 'once the first is ended, the second edits at once');
  const three = await open('three');
  await isRefused(three, 'and is the one to keep it');
  two.stop();
  await sleep(4000);
  await goesThrough(three, "once that one's window is closed, the third edits at once");

  const four = await open('four');
  process.kill(three.pid(), 'SIGKILL');
  await sleep(2000);
  await isRefused(four, 'a session that was killed still holds the checkout');
  four.stop();
  await sleep(3000);
  const ahead = 3700_000;
  api.state.now = () => Date.now() + ahead;
  const five = await open('five');
  await goesThrough(five, 'until a session starts an hour after its last renewal');
  five.stop();
  three.stop();
  model.close();
  await api.close();
};

installPlugin(process.env.REF);
for (const mode of ['checkout', 'repository']) await scenario(mode);
console.log(failed ? `\n${failed} checks failed` : '\nevery check passed');
process.exit(failed ? 1 : 0);
