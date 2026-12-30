import test from 'tape-six';
import {execFileSync} from 'node:child_process';
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync
} from 'node:fs';
import {join, relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {git, host, makeRepo, removeAll, scratch} from './helpers.mjs';
import {
  PROJECT,
  addressOf,
  identityOf,
  keysOf,
  projectNameOf,
  remoteOf,
  topOf,
  withoutSecret
} from '../plugins/program-clerk/scripts/lib/checkout.mjs';

test('every form of one repository is one address, and a path on this machine is none', t => {
  // The server holds its own copy to the same forms (vault-storage's tests/test-project-identity.ts).
  for (const url of [
    'https://github.com/example/demo',
    'https://github.com/example/demo.git',
    'https://github.com/example/demo/',
    'https://github.com:443/example/demo.git',
    'https://GitHub.com/Example/Demo',
    'https://user:secret@github.com/example/demo.git',
    'git+ssh://git@github.com/example/demo.git',
    'git@github.com:example/demo.git',
    'ssh://git@github.com:22/example/demo.git',
    'ssh://git@ssh.github.com:443/example/demo.git',
    'github.com/example/demo'
  ]) {
    t.equal(addressOf(url), 'github.com/example/demo', url);
  }
  const others = {
    'ssh://git@altssh.gitlab.com:443/group/sub/demo.git': 'gitlab.com/group/sub/demo',
    'ssh://git@host.example:2222/x/y.git': 'host.example/x/y',
    'git@gitserver:x/y.git': 'gitserver/x/y',
    '/srv/git/demo.git': '',
    '../demo': '',
    'file:///srv/git/demo.git': '',
    'C:\\git\\demo': '',
    'C:/git/demo.git': '',
    'my-app': '',
    '': ''
  };
  for (const [url, address] of Object.entries(others))
    t.equal(addressOf(url), address, url || '(none)');
  t.equal(
    addressOf('git@work:example/demo.git', host => (host === 'work' ? 'github.com' : host)),
    'github.com/example/demo',
    'the host an SSH alias stands for'
  );
});

test("an origin's URL is kept with no secret in it", t => {
  const forms = {
    'https://someone:TOKEN@git.example.com/o/r.git': 'https://git.example.com/o/r.git',
    'https://TOKEN@github.com/o/r': 'https://github.com/o/r',
    'HTTP://u:p@ss@h.example/x': 'HTTP://h.example/x',
    'https://github.com/o/r@v1': 'https://github.com/o/r@v1',
    'ssh://git@github.com/o/r.git': 'ssh://git@github.com/o/r.git',
    'ssh://git:pass@host.example:2222/x/y.git': 'ssh://git@host.example:2222/x/y.git',
    'git@github.com:o/r.git': 'git@github.com:o/r.git',
    '/srv/git/demo.git': '/srv/git/demo.git',
    '': ''
  };
  for (const [url, kept] of Object.entries(forms))
    t.equal(withoutSecret(url), kept, url || '(none)');
  const home = scratch();
  try {
    const repo = makeRepo(join(home, 'repo'), 'http://u:p@[::1]:3000/o/r');
    t.equal(remoteOf(repo), 'http://[::1]:3000/o/r', 'an address that is not read as one, too');
    t.equal(keysOf(repo, 'repository').resource, 'repo:http://[::1]:3000/o/r');
  } finally {
    removeAll(home);
  }
});

test('the keys of a checkout in each mode', t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'), 'https://github.com/example/demo.git');
  const local = makeRepo(join(home, 'local'), null);
  t.deepEqual(keysOf(repo, 'repository'), {
    resource: 'repo:github.com/example/demo',
    role: 'repo:github.com/example/demo'
  });
  t.deepEqual(keysOf(repo, 'checkout'), {
    resource: `repo:github.com/example/demo@${host}:${repo}`,
    role: 'repo:github.com/example/demo'
  });
  t.deepEqual(keysOf(local, 'checkout'), {
    resource: `repo:${host}:${local}`,
    role: `repo:${host}:${local}`
  });
  t.deepEqual(keysOf(local, 'repository'), keysOf(local, 'checkout'));
  removeAll(home);
});

// A deadline already gone leaves git no time: what still answers was read with no git at all.
const gone = () => Date.now() - 1;
const NO_ANSWER = /^git did not answer: /;

test("a checkout's config says whether it has a remote, and git gives the URL", t => {
  const home = scratch();
  try {
    const repo = makeRepo(join(home, 'repo'), 'https://github.com/example/demo.git');
    const local = makeRepo(join(home, 'local'), null);
    t.equal(remoteOf(repo), 'github.com/example/demo');
    t.equal(remoteOf(local, gone()), '', 'no remote, read from the config');
    t.matchString(t.throws(() => remoteOf(repo, gone()))?.message, NO_ANSWER);
    appendFileSync(join(local, '.git', 'config'), '[include]\n\tpath = more.config\n');
    t.matchString(t.throws(() => remoteOf(local, gone()))?.message, NO_ANSWER, 'an include');
    t.equal(remoteOf(local), '', 'git says none');
  } finally {
    removeAll(home);
  }
});

test('where the config names an origin, a failure of git is never "no remote"', t => {
  const home = scratch();
  try {
    const broken = makeRepo(join(home, 'broken'));
    appendFileSync(join(broken, '.git', 'config'), '[broken\n');
    const failed = t.throws(() => remoteOf(broken));
    t.matchString(failed?.message, /^git exited with status \d+ \(fatal: bad config .*\): git -C /);
    const cased = makeRepo(join(home, 'cased'), null);
    git(cased, 'remote', 'add', 'Origin', 'https://github.com/example/demo.git');
    t.throws(() => git(cased, 'remote', 'get-url', 'origin'), 'git names no origin');
    t.equal(remoteOf(cased, gone()), '', 'nor does the config');
  } finally {
    removeAll(home);
  }
});

test("a text as a project's name, in the form the server takes", t => {
  const named = {
    'my-app': 'my-app',
    'app2.web': 'app2.web',
    My_App: 'my-app',
    'My App (old)': 'my-app--old-',
    _private: 'private',
    '.dotfiles': 'dotfiles',
    café: 'caf-',
    メモ: ''
  };
  for (const [text, project] of Object.entries(named)) {
    t.equal(projectNameOf(text), project, text);
    t.equal(PROJECT.test(projectNameOf(text)), project !== '', `${text}: taken or none`);
  }
});

test('a checkout is found by its naming file, else its origin, else its folder', t => {
  const home = scratch();
  try {
    const repo = makeRepo(join(home, 'shop-work'), 'git@github.com:Acme/shop.git');
    const origin = {identity: 'github.com/acme/shop', from: 'origin'};
    t.deepEqual(identityOf(repo), origin);
    git(repo, 'worktree', 'add', '-q', join(home, 'linked'));
    t.deepEqual(identityOf(topOf(join(home, 'linked'))), origin, 'its linked worktree');
    const file = text => {
      mkdirSync(join(repo, '.program-clerk'), {recursive: true});
      writeFileSync(join(repo, '.program-clerk', 'project'), text);
      return identityOf(repo);
    };
    t.deepEqual(file('https://me:secret@github.com/oldco/shop.git\n'), {
      identity: 'github.com/oldco/shop',
      from: 'file'
    });
    t.deepEqual(file('Our shop\nand more\n'), {identity: 'Our shop', from: 'file'});
    t.deepEqual(file(' \n'), origin, 'an empty file says nothing');

    const local = makeRepo(join(home, 'My_App'), null);
    t.deepEqual(identityOf(local), {identity: 'My_App', from: 'folder'});
    git(local, 'worktree', 'add', '-q', join(home, 'other'));
    t.equal(
      identityOf(topOf(join(home, 'other'))).identity,
      'My_App',
      "its main checkout's folder"
    );
    git(local, 'remote', 'add', 'origin', '/srv/git/app.git');
    t.equal(identityOf(local).from, 'folder', 'an origin on this machine');
  } finally {
    removeAll(home);
  }
});

test("a checkout's folder gives its top and project, and git answers the rest", t => {
  const home = scratch();
  try {
    const repo = makeRepo(join(home, 'repo'));
    t.equal(topOf(home, gone()), '', 'no .git above it');
    t.equal(topOf(repo), repo);
    t.matchString(t.throws(() => topOf(repo, gone()))?.message, NO_ANSWER);
    const local = makeRepo(join(home, 'local'), null);
    t.equal(identityOf(local, gone()).identity, 'local', 'a .git folder with no origin');
    git(repo, 'worktree', 'add', '-q', join(home, 'linked'));
    const linked = topOf(join(home, 'linked'));
    t.equal(remoteOf(linked), 'github.com/example/repo');
    t.matchString(t.throws(() => identityOf(linked, gone()))?.message, NO_ANSWER);
    t.matchString(t.throws(() => remoteOf(linked, gone()))?.message, NO_ANSWER);
  } finally {
    removeAll(home);
  }
});

test('a repository that git refuses is no folder outside a checkout', t => {
  const home = scratch();
  const own = {...process.env};
  try {
    const repo = makeRepo(join(home, 'repo'));
    git(repo, 'worktree', 'add', '-q', join(home, 'linked'));
    const bare = makeRepo(join(home, 'bare'), null);
    git(bare, 'config', 'core.bare', 'true');
    mkdirSync(join(home, 'stray', '.git'), {recursive: true});
    t.equal(topOf(bare), '', 'a bare one has no top');
    // As in another user's repository; the system's configuration could allow it.
    Object.assign(process.env, {GIT_TEST_ASSUME_DIFFERENT_OWNER: '1', GIT_CONFIG_NOSYSTEM: '1'});
    for (const name of ['repo', 'linked'])
      t.matchString(
        t.throws(() => topOf(join(home, name)))?.message,
        /^git exited with status 128 \(fatal: detected dubious ownership .*\): git -C /,
        name
      );
    t.equal(topOf(join(home, 'stray')), '', 'a stray .git is no repository');
  } finally {
    for (const name of ['GIT_TEST_ASSUME_DIFFERENT_OWNER', 'GIT_CONFIG_NOSYSTEM'])
      if (own[name] === undefined) delete process.env[name];
      else process.env[name] = own[name];
    removeAll(home);
  }
});

// git blocks opening a FIFO no one writes to: a stall on demand. Windows has no FIFO.
test('a git that stalls gives no answer, never "none"', {skip: process.platform === 'win32'}, t => {
  const home = scratch();
  try {
    const repo = makeRepo(join(home, 'repo'));
    const local = makeRepo(join(home, 'local'), null);
    const fifo = join(home, 'fifo');
    execFileSync('mkfifo', [fifo]);
    for (const dir of [repo, local]) git(dir, 'config', 'include.path', fifo);
    const soon = () => Date.now() + 300;
    const stalled = t.throws(() => remoteOf(repo, soon()));
    t.matchString(stalled?.message, NO_ANSWER);
    t.equal(stalled?.cause?.code, 'ETIMEDOUT');
    t.matchString(t.throws(() => remoteOf(local, soon()))?.message, NO_ANSWER, 'no remote');
    t.matchString(t.throws(() => topOf(repo, soon()))?.message, NO_ANSWER, 'the top');
  } finally {
    removeAll(home);
  }
});

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const files = dir =>
  readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
// What a user reads: the plugin, the marketplaces and manifests, Goose's hooks, the other agents'
// packages, and the documents; the tests are left out.
const shipped = () => [
  ...files(join(ROOT, 'plugins')),
  ...files(join(ROOT, '.claude-plugin')),
  ...files(join(ROOT, '.goose-plugin')),
  ...files(join(ROOT, 'hooks')),
  ...files(join(ROOT, 'agent-plugins')),
  ...files(join(ROOT, 'copilot')),
  ...files(join(ROOT, 'devin')),
  ...files(join(ROOT, '.github')),
  ...readdirSync(ROOT)
    .filter(name => name.endsWith('.md'))
    .map(name => join(ROOT, name))
];

test('no text the plugin ships or the documents say names the old product', t => {
  const found = [];
  for (const file of shipped()) {
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, i) => {
      // The queue's tracker kind on the wire keeps the name.
      const rest = line.replaceAll("'vault'", '');
      if (/vault/i.test(rest)) found.push(`${relative(ROOT, file)}:${i + 1}`);
    });
  }
  t.deepEqual(found, []);
});

test('no shipped text, document, or test cites an internal decision or quotes a person', t => {
  // A decision, a question, or an arc of the private notes, by its number; or a quote in italics.
  const cited =
    /\b(?:[DQ]\d{2,4}|questions? \d{2,4}|arc \d+[a-z]?|\d+[a-z]{1,2}(?:-\d+[a-z]?)+)\b|(?:^|[\s(])_"/;
  // A test's data may hold such a number, so only its comments and titles are read.
  const prose = /^\s*(?:\/\/|\/?\*|#|(?:await )?test\()/;
  const citedIn = (file, read) =>
    readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .map((line, i) => ({line, place: `${relative(ROOT, file)}:${i + 1}`}))
      .filter(({line}) => read.test(line))
      .filter(({line}) => cited.test(line))
      .map(({place}) => place);
  t.deepEqual(
    [
      ...shipped().flatMap(file => citedIn(file, /^/)),
      ...files(join(ROOT, 'tests')).flatMap(file => citedIn(file, prose))
    ],
    []
  );
});

// An agent matches a rule by its text, where a `*` in a path takes `..` too, so it reaches any script.
test('no permission rule a document offers has a wildcard in the path of a script', t => {
  const wide = /\b(?:Bash|Exec|command|shell|unsandboxed)\([^)]*\*\S*\.mjs/;
  const found = shipped().flatMap(file =>
    readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .flatMap((line, i) => (wide.test(line) ? [`${relative(ROOT, file)}:${i + 1}`] : []))
  );
  t.deepEqual(found, []);
});

test('a test that runs a program it wrote has `writeProgram` write it', t => {
  const found = readdirSync(join(ROOT, 'tests'))
    .filter(name => name.endsWith('.mjs'))
    .flatMap(name =>
      readFileSync(join(ROOT, 'tests', name), 'utf8')
        .split(/\r?\n/)
        .flatMap((line, i) => (/0o7[0-7]5/.test(line) ? [`${name}:${i + 1}`] : []))
    );
  t.deepEqual(found, []);
});

// Claude Code drops a skill's whole frontmatter when it does not parse, silently: a `: ` inside an
// unquoted value's continuation lines reads as a new key.
test("a skill's or an agent's frontmatter has no `: ` in an unquoted value's continuation lines", t => {
  const found = [];
  const pages = files(join(ROOT, 'plugins')).filter(file =>
    /[\\/](skills[\\/][^\\/]+[\\/]SKILL|agents[\\/][^\\/]+)\.md$/.test(file)
  );
  t.ok(pages.length >= 7, 'every skill and agent is read');
  for (const file of pages) {
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    const end = lines.indexOf('---', 1);
    lines.slice(1, end).forEach((line, i) => {
      if (/^\s+\S/.test(line) && !/^\s+["']/.test(line) && /: /.test(line)) {
        found.push(`${relative(ROOT, file)}:${i + 2}`);
      }
    });
  }
  t.deepEqual(found, []);
});
