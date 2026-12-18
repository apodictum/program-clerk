import {readdirSync} from 'node:fs';
import test from 'tape-six';
import {argsOf, commandOf} from '../plugins/program-clerk/scripts/lib/args.mjs';
import {SCRIPTS, hookEnv, removeAll, runScript, scratch} from './helpers.mjs';

const usage = 'usage: demo';
const takes = {
  words: 1,
  values: ['title', 'body-file'],
  flags: ['json', 'dry-run'],
  either: ['scan'],
  usage
};
const refusal = (argv, spec = takes) => {
  try {
    argsOf(argv, spec);
  } catch (error) {
    return error instanceof TypeError ? error.message : String(error);
  }
  return null;
};

test('an option is written with a space or an equals sign, and read by its camelCase name', t => {
  const read = {_: ['p'], title: 'a b', bodyFile: 'x=y.md', json: true};
  t.deepEqual(argsOf(['p', '--title', 'a b', '--body-file', 'x=y.md', '--json'], takes), read);
  t.deepEqual(argsOf(['--json', '--title=a b', 'p', '--body-file=x=y.md'], takes), read);
  t.deepEqual(argsOf(['--scan'], takes), {_: [], scan: true}, 'one that may go without a value');
  t.deepEqual(argsOf(['--scan=0.2', 'p'], takes), {_: ['p'], scan: '0.2'});
  t.deepEqual(argsOf(['--scan', 'p'], takes), {_: ['p'], scan: true});
});

test('a value may look like an option, unless the script takes one of that name', t => {
  t.equal(argsOf(['--title', '--start-server hangs'], takes).title, '--start-server hangs');
  t.equal(refusal(['--title', '--json']), `--title needs a value\n${usage}`);
  t.equal(argsOf(['--title=--json'], takes).title, '--json');
});

test('the bare word that is a text may look like an option, and no other may', t => {
  const item = {words: 2, text: 1, values: ['section'], flags: ['json'], usage};
  const read = {_: ['p', '--report mixes the output'], section: 'active'};
  t.deepEqual(argsOf(['p', '--report mixes the output', '--section', 'active'], item), read);
  t.deepEqual(argsOf(['--section=active', 'p', '--report mixes the output'], item), read);
  t.deepEqual(argsOf(['p', '--report=x mixes'], item)._, ['p', '--report=x mixes']);
  t.deepEqual(argsOf(['p', '--section=x y'], item), {_: ['p'], section: 'x y'}, 'its own option');
  t.equal(refusal(['p', '--report'], item), `unknown option: --report\n${usage}`, 'no space');
  t.equal(refusal(['--report mixes', 'p'], item), `unknown option: --report mixes\n${usage}`);
  t.equal(refusal(['p', 'A.', '--sectoin=a b'], item), `unknown option: --sectoin\n${usage}`);
});

test('what a script does not take is refused, with how it is used', t => {
  t.equal(refusal(['--titel', 'x']), `unknown option: --titel\n${usage}`);
  t.equal(refusal(['--titel=x']), `unknown option: --titel\n${usage}`);
  t.equal(refusal(['--title']), `--title needs a value\n${usage}`);
  t.equal(refusal(['--title=']), `--title needs a value\n${usage}`);
  t.equal(refusal(['--json=1']), `--json takes no value\n${usage}`);
  t.equal(refusal(['a', 'b']), `unexpected argument: b\n${usage}`);
});

test("a command takes its own options, not another's", t => {
  const commands = {list: {words: 1, flags: ['json']}, file: {values: ['title']}};
  t.deepEqual(commandOf(['list', 'p', '--json'], commands, usage), {
    command: 'list',
    opts: {_: ['p'], json: true}
  });
  for (const [argv, message] of [
    [['list', '--title=x'], `unknown option: --title\n${usage}`],
    [['lst'], `unknown command: lst\n${usage}`],
    [['toString'], `unknown command: toString\n${usage}`],
    [[], usage]
  ])
    t.throws(
      () => commandOf(argv, commands, usage),
      error => error instanceof TypeError && error.message === message,
      argv.join(' ')
    );
});

// The words each script needs before an option is read.
const WORDS = {
  'check.mjs': [],
  'digest.mjs': [],
  'folder.mjs': [],
  'forge.mjs': ['token', 'show'],
  'handoff.mjs': ['who'],
  'key.mjs': ['show'],
  'key-scan.mjs': [],
  'lint.mjs': [],
  'notes.mjs': ['put', 'topics/a.md'],
  'queue.mjs': ['list', 'demo'],
  'reflect.mjs': ['start'],
  'rules.mjs': ['show'],
  'rules-review.mjs': ['start'],
  'wrap.mjs': ['log.md'],
  'sweep/compact.mjs': ['plan', 'logs'],
  'sweep/enrich.mjs': ['prepare'],
  'sweep/retire.mjs': ['plan', 'demo'],
  'sweep/sweep.mjs': ['begin'],
  'sweep/triage.mjs': ['prepare', 'newTag']
};
const STARTED_BY_A_PROGRAM = ['mcp-bridge.mjs', 'mcp-headers.mjs', 'pair-listener.mjs', 'run.mjs'];

test('every script says how it is used, and refuses an option it does not know before it does anything', async t => {
  const entries = folder =>
    readdirSync(new URL(folder, SCRIPTS)).filter(name => name.endsWith('.mjs'));
  const scripts = [...entries('./'), ...entries('sweep/').map(name => `sweep/${name}`)];
  t.deepEqual(
    scripts.filter(name => !(name in WORDS)).toSorted(),
    STARTED_BY_A_PROGRAM,
    'a new script joins the list'
  );
  const home = scratch();
  // No key and no address: a script that went on would fail for that.
  const env = hookEnv(home, null);
  for (const [script, words] of Object.entries(WORDS)) {
    const help = await runScript(script, [...words, '--help'], {cwd: home, env});
    t.equal(help.code, 0, `${script} --help`);
    t.matchString(help.stdout, /^usage:/, script);
    for (const option of [['--nope', 'x'], ['--nope=x']]) {
      const {code, stdout, stderr} = await runScript(script, [...words, ...option], {
        cwd: home,
        env
      });
      t.ok(code !== 0 && stdout === '', `${script} ${option.join(' ')}`);
      t.matchString(stderr, /^unknown option: --nope\r?\nusage:/, script);
    }
  }
  removeAll(home);
});
