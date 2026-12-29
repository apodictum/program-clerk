import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import test from 'tape-six';
import {run} from '../plugins/program-clerk/scripts/lib/notes-cli.mjs';
import {workFolder} from '../plugins/program-clerk/scripts/lib/sandbox.mjs';
import {fakeServer, makeRepo, removeAll, scratch, tempAt} from './helpers.mjs';

const PATH = 'projects/shop/decisions.md';
const ROUTE = `/notes/${PATH}`;
const TEXT =
  '# Decisions\r\n\r\n## D1. Keep “both” — as written\r\n\r\nWhy:\ttabs, `code`, and $HOME.\r\n';
const NEW = ['--title', 'shop — Decisions', '--type', 'project'];

const open = async (routes = {}) => {
  const dir = scratch();
  const server = await fakeServer({
    'GET /notes/projects/': {body: {files: ['shop/']}},
    'GET /projects/addresses': {body: {items: []}},
    ...routes
  });
  const env = {
    PROGRAM_CLERK_URL: server.base,
    PROGRAM_CLERK_KEY: 'test-key',
    XDG_CACHE_HOME: join(dir, 'cache'),
    XDG_STATE_HOME: join(dir, 'state')
  };
  const file = join(dir, 'decisions.md');
  writeFileSync(file, TEXT);
  const s = {
    dir,
    cwd: dir,
    file,
    server,
    put: async (...args) => {
      const lines = [];
      await run(['put', ...args], {env, cwd: s.cwd, out: line => lines.push(line)});
      return JSON.parse(lines.join('\n'));
    },
    writes: () => server.requests.filter(r => r.method === 'PUT'),
    close: async () => {
      await server.close();
      removeAll(dir);
    }
  };
  return s;
};

test("a file becomes a new note with its text as it stands, and the server's answer is passed on", async t => {
  const s = await open({
    [`PUT ${ROUTE}`]: {body: {etag: '"e1"', oversized: [{path: PATH, remedy: 'split'}]}}
  });
  try {
    const said = await s.put(PATH, '--file', s.file, ...NEW, '--summary', 'What was decided.');
    t.deepEqual(said, {path: PATH, etag: '"e1"', oversized: [{path: PATH, remedy: 'split'}]});
    const [sent] = s.writes();
    t.deepEqual(sent.json, {
      frontmatter: {
        title: 'shop — Decisions',
        type: 'project',
        status: 'active',
        agent: {summary: 'What was decided.'}
      },
      body: TEXT
    });
    t.equal(sent.auth, 'Bearer test-key');
    t.equal(readFileSync(s.file, 'utf8'), TEXT, "the person's file stays, in the temp folder too");
  } finally {
    await s.close();
  }
});

test('an answer with no body gives the etag its header carries', async t => {
  const s = await open({
    [`PUT ${ROUTE}`]: {body: ' ', headers: {etag: '"e2"', 'content-type': 'text/plain'}}
  });
  try {
    t.deepEqual(await s.put(PATH, '--file', s.file, ...NEW), {path: PATH, etag: '"e2"'});
  } finally {
    await s.close();
  }
});

test('a note that is there is replaced only by its etag', async t => {
  const s = await open({
    [`GET ${ROUTE}`]: {body: '# Held'},
    [`PUT ${ROUTE}`]: ({req}) =>
      req.headers['if-match'] === '"e1"'
        ? {body: {etag: '"e3"'}}
        : {status: 412, body: {code: 'preconditionFailed', error: 'the document changed'}}
  });
  try {
    await t.rejects(s.put(PATH, '--file', s.file, ...NEW), /is there already.*--etag/);
    t.equal(s.writes().length, 0);
    for (const etag of ['"e1"', 'e1'])
      t.equal((await s.put(PATH, '--file', s.file, '--etag', etag)).etag, '"e3"', etag);
    t.deepEqual(s.writes()[0].json, {frontmatter: {}, body: TEXT}, 'what is not named stays');
    await t.rejects(s.put(PATH, '--file', s.file, '--etag', 'e0'), /412 preconditionFailed/);
  } finally {
    await s.close();
  }
});

test('nothing is written when the server does not say that the note is new', async t => {
  const s = await open({[`GET ${ROUTE}`]: {status: 403, body: {code: 'forbidden', error: 'no'}}});
  try {
    await t.rejects(s.put(PATH, '--file', s.file, ...NEW), /nothing written.*403 forbidden/);
    t.equal(s.writes().length, 0);
  } finally {
    await s.close();
  }
});

test('a file that is no plain text, or brings its own frontmatter, is refused', async t => {
  const s = await open({[`PUT ${ROUTE}`]: {body: {etag: '"e1"'}}});
  const save = content => {
    writeFileSync(s.file, content);
    return s.put(PATH, '--file', s.file, ...NEW);
  };
  try {
    await t.rejects(save(Buffer.from([0x63, 0x61, 0x66, 0xe9])), /not UTF-8/);
    await t.rejects(save(' \n'), /is empty/);
    await t.rejects(save('---\ntitle: A\n---\n\nText.\n'), /starts with frontmatter/);
    await t.rejects(save('---\r\ntitle: A\r\n---\r\n\r\nText.\r\n'), /starts with frontmatter/);
    await t.rejects(s.put(PATH, '--file', join(s.dir, 'none.md'), ...NEW), /ENOENT/);
    t.equal(s.server.requests.length, 0, 'before anything is asked');
    const ruled = '---\n\nText under a rule.\n\n---\n';
    await save(ruled);
    t.equal(s.writes()[0].json.body, ruled, 'a line across the page is text');
  } finally {
    await s.close();
  }
});

test('a path is a note in a project the account has, and a new note names its title and type', async t => {
  const s = await open({'PUT /notes/*': {body: {etag: '"e1"'}}});
  try {
    for (const path of ['decisions', '/topics/a.md', 'topics/../a.md', 'topics//a.md', './a.md'])
      await t.rejects(s.put(path, '--file', s.file, ...NEW), /a note's path/, path);
    await t.rejects(s.put(PATH, '--file', s.file, '--title', 'T'), /needs --title and --type/);
    await t.rejects(s.put(PATH, ...NEW), /usage/);
    await t.rejects(
      s.put('projects/shpo/decisions.md', '--file', s.file, ...NEW),
      /no project named "shpo"/
    );
    t.equal(s.writes().length, 0);
    await s.put('topics/Café notes.md', '--file', s.file, '--title', 'T', '--type', 'permanent');
    t.deepEqual(
      s.writes().map(r => r.path),
      ['/notes/topics/Caf%C3%A9%20notes.md']
    );
  } finally {
    await s.close();
  }
});

test("a checkout's first note records its project, and no name of a document's starts another", async t => {
  const s = await open({'PUT /notes/*': {body: {etag: '"e1"'}}});
  s.cwd = makeRepo(join(s.dir, 'demo'));
  try {
    const named = 'projects/other-name/decisions.md';
    await t.rejects(
      s.put(named, '--file', s.file, ...NEW),
      /no project named "other-name"\. Check the name\. This checkout's project is demo\./
    );
    await t.rejects(s.put(named, '--file', s.file, ...NEW, '--new'), /unknown option: --new/);
    t.deepEqual(
      s.server.requests.filter(r => r.method !== 'GET'),
      []
    );
    await s.put('projects/demo/decisions.md', '--file', s.file, ...NEW);
    t.deepEqual(
      s.server.requests.filter(r => r.method !== 'GET').map(r => r.path),
      ['/projects/record', '/notes/projects/demo/decisions.md']
    );
  } finally {
    await s.close();
  }
});

test("a file made in the plugin's own folder goes once it is saved, and stays when it is not", async t => {
  let status = 400;
  const s = await open({[`PUT ${ROUTE}`]: () => ({status, body: {etag: '"e1"', error: 'no'}})});
  const folder = workFolder();
  const made = join(folder, 'part.md');
  const clone = join(s.dir, 'tmp.Ab3dE6');
  mkdirSync(clone);
  const theirs = join(clone, 'doc.md');
  try {
    writeFileSync(made, TEXT);
    writeFileSync(theirs, TEXT);
    await t.rejects(s.put(PATH, '--file', made, ...NEW), /nothing written/);
    t.ok(existsSync(made));
    status = 200;
    await s.put(PATH, '--file', made, ...NEW);
    t.notOk(existsSync(dirname(made)));
    await s.put(PATH, '--file', theirs, ...NEW);
    t.ok(existsSync(theirs), 'a clone in the temp folder is no work file');
  } finally {
    removeAll(folder);
    await s.close();
  }
});

test("so does one in OpenCode's own folder of the temp folder", async t => {
  const s = await open({[`PUT ${ROUTE}`]: {body: {etag: '"e1"'}}});
  const undo = tempAt(s.dir);
  const folder = workFolder({OPENCODE_SESSION_ID: 'ses_a'});
  const made = join(folder, 'part.md');
  try {
    t.equal(dirname(folder), join(tmpdir(), 'opencode'));
    writeFileSync(made, TEXT);
    await s.put(PATH, '--file', made, ...NEW);
    t.notOk(existsSync(folder));
  } finally {
    undo();
    await s.close();
  }
});
