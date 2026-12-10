// What claude-config's scripts take from the plugin, pinned here so a change that breaks them fails
// before a release: the exports its scripts import, by type and arity, as its own
// `skills/pc-notes/program-clerk-plugin.test.mjs` checks them, and the two command lines its
// `pc-reorg` runs to confirm a folder's summary, which no export shows.

import {spawn} from 'node:child_process';
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'tape-six';
import {fakeServer, hookEnv, removeAll, scratch} from './helpers.mjs';

const SCRIPTS = new URL('../plugins/program-clerk/scripts/', import.meta.url);

// A number is an arity, for a reader that passes arguments by position; a string is a type.
const MODULES = {
  'lib/queue.mjs': {SOURCE_RE: 'object', SOURCE_HELP: 'string', queueOf: 2, fileItem: 3},
  'lib/common.mjs': {NO_KEY: 'string', connectionOf: 0},
  'lib/http.mjs': {request: 2, call: 2},
  'lib/checkout.mjs': {identityOf: 2},
  'lib/project.mjs': {projectAt: 3, keptProject: 2, findProject: 3},
  'lib/queue-cli.mjs': {run: 1},
  'lib/github.mjs': {
    collectRepo: 1,
    commitBaseline: 'function',
    appendRuns: 'function',
    eventLine: 1,
    renderBrief: 1
  }
};

for (const [relative, exports] of Object.entries(MODULES)) {
  test(`${relative} has the exports claude-config imports`, async t => {
    const module = await import(new URL(relative, SCRIPTS).href);
    for (const [name, shape] of Object.entries(exports)) {
      const value = module[name];
      if (typeof shape === 'number') {
        t.equal(typeof value, 'function', `${name} is a function`);
        t.equal(value?.length, shape, `${name} takes ${shape} arguments`);
      } else {
        t.equal(typeof value, shape, `${name} is of type ${shape}`);
      }
    }
  });
}

const runScript = (relative, args, env, signal) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL(relative, SCRIPTS)), ...args], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    // A kill on abort, not spawn's signal option, so a stopped run adds no failure of its own.
    signal.addEventListener('abort', () => child.kill(), {once: true});
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => (stdout += chunk));
    child.stderr.on('data', chunk => (stderr += chunk));
    child.on('error', reject);
    child.on('close', code => resolve({code, stdout, stderr}));
  });

const FOLDER = 'projects/p/lessons.md';
const ABOUT = 'projects/p/lessons/_about.md';
const AGENT = {
  summary: 'Lessons of the project, by subject.',
  key_concepts: ['lessons'],
  complexity: 'hub'
};

const routes = w => ({
  'GET /system/lint': {
    body: {
      coverage: {
        enrichment: {
          total: 1,
          enriched: 1,
          unenriched: 0,
          unenrichedRecords: [],
          folders: [
            {
              recordId: 'ra',
              filePath: ABOUT,
              folder: FOLDER,
              hash: 'folder-hash',
              pieces: 2,
              summary: true,
              stale: false
            }
          ]
        }
      }
    }
  },
  'GET /tags': {body: {items: []}},
  'GET /sections': {body: {items: [{recordId: 'ra', filePath: ABOUT}], total: 1}},
  'GET /sections/ra': {
    body: {recordId: 'ra', filePath: ABOUT, type: 'meta', title: 'About', bodyHash: 'h-ra'}
  },
  'GET /sections/ra/fm': {body: {frontmatter: {agent: AGENT}}},
  [`GET /notes/${FOLDER}`]: {
    body: '---\ntype: project\n---\n# Lessons\n\nOne lesson.\n',
    headers: {'x-program-clerk-composed': 'true', etag: 'W/"folder"'}
  },
  [`GET /notes/${ABOUT}`]: {
    body: '---\ntype: meta\n---\nAbout the lessons.\n',
    headers: {etag: '"a1"'}
  },
  [`PUT /notes/${ABOUT}`]: ({json}) => {
    w.put = json;
    return {body: {ok: true}};
  },
  'POST /leases/claim': ({json}) => ({
    body: {
      claimToken: 'token-1',
      expiresAt: '2026-11-29T23:00:00.000Z',
      claimed: json.resources,
      held: []
    }
  }),
  'POST /leases/release': {body: {released: 1}}
});

// A script waits out a failed call for 90 s, so the cap stops a broken run sooner.
test("sweep/enrich.mjs takes pc-reorg's two command lines", {timeout: 20_000}, async t => {
  const dir = scratch();
  const w = {put: null};
  const server = await fakeServer(routes(w));
  const env = hookEnv(dir, server.base);
  const records = join(dir, 'about.txt');
  const ws = join(dir, 'about-ws.json');
  const enrichments = join(dir, 'about-enr.json');
  try {
    writeFileSync(records, `${ABOUT}\n`);
    const prepared = await runScript(
      'sweep/enrich.mjs',
      ['prepare', '--refresh', `--records=${records}`, '--holder=reorg-about', `--out=${ws}`],
      env,
      t.signal
    );
    t.equal(prepared.code, 0, `prepare exits 0 ${prepared.stderr.trim()}`);
    if (prepared.code !== 0) return;
    const worksheet = JSON.parse(readFileSync(ws, 'utf8'));
    t.deepEqual(
      worksheet.items.map(item => [item.filePath, item.currentAgent]),
      [[ABOUT, AGENT]],
      'the worksheet holds the folder with its summary'
    );

    const {summary, key_concepts, complexity} = AGENT;
    writeFileSync(enrichments, JSON.stringify({[ABOUT]: {summary, key_concepts, complexity}}));
    const applied = await runScript(
      'sweep/enrich.mjs',
      ['apply', `--worksheet=${ws}`, `--enrichments=${enrichments}`],
      env,
      t.signal
    );
    t.equal(applied.code, 0, `apply exits 0 ${applied.stderr.trim()}`);
    t.deepEqual(JSON.parse(applied.stdout).written, [ABOUT], 'apply writes it again');
    t.match(
      w.put?.frontmatter?.agent,
      {summary: AGENT.summary, derived_from_hash: 'folder-hash'},
      "the summary as it was, derived from the folder's hash"
    );
  } finally {
    await server.close();
    removeAll(dir);
  }
});
