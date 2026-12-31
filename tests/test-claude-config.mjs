// What claude-config's scripts take from the plugin, pinned so a change that breaks them fails
// before a release: the exports they import, the fields its `rank-projects` reads of what they answer,
// and the command lines its `pc-reorg` and its `apodictum` run, which no export shows.

import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'tape-six';
import {fakeServer, hookEnv, makeRepo, removeAll, scratch} from './helpers.mjs';

const SCRIPTS = new URL('../plugins/program-clerk/scripts/', import.meta.url);

// A number is an arity, for a reader that passes arguments by position; a string is a type.
const MODULES = {
  'lib/queue.mjs': {
    SOURCE_RE: 'object',
    SOURCE_HELP: 'string',
    queueOf: 2,
    fileItem: 3,
    listAll: 1
  },
  'lib/common.mjs': {NO_KEY: 'string', connectionOf: 0, holderOf: 1, sessionOf: 0},
  'lib/http.mjs': {request: 2, call: 2},
  'lib/checkout.mjs': {identityOf: 2, addressOf: 1},
  'lib/project.mjs': {projectAt: 3, keptProject: 2, findProject: 3},
  'lib/queue-cli.mjs': {run: 1},
  'lib/digest.mjs': {readyIn: 2},
  'lib/lease.mjs': {itemResource: 2},
  'lib/pool.mjs': {pool: 1},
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

test('rank-projects finds what it reads of an item, and which ones are ready', async t => {
  const [{connectionOf}, {request}, {listAll}, {readyIn}, {itemResource}] = await Promise.all(
    ['common', 'http', 'queue', 'digest', 'lease'].map(
      name => import(new URL(`lib/${name}.mjs`, SCRIPTS).href)
    )
  );
  const note = (project, name, fields = {}) => ({
    path: `projects/${project}/queue/${name}.md`,
    title: name,
    frontmatter: {title: `The ${name} item`, section: 'backlog', ...fields}
  });
  const notes = [
    note('p', 'second'),
    note('p', 'first'),
    note('p', 'taken'),
    note('p', 'blocked', {blocked_by: 'projects/p/queue/first.md'}),
    note('q', 'other'),
    note('p', 'watched', {section: 'watching'})
  ];
  const dir = scratch();
  const server = await fakeServer({
    'GET /notes/projects/': {body: {files: ['p/', 'q/']}},
    'POST /resolve': ({json}) => ({
      body: {
        items: json.wikilinks.map(link => ({
          filePath: link.replace(/\/queue\.md$/, '/queue/_about.md')
        }))
      }
    }),
    'POST /notes/query': ({json}) => ({
      body: {items: notes.filter(n => n.path.startsWith(`${json.folder}/`)).slice(json.offset)}
    })
  });
  try {
    const conn = connectionOf(hookEnv(dir, server.base));
    const items = await listAll((route, options = {}) => request(conn, route, options));
    t.deepEqual(
      items.map(({project, path, section, title}) => ({project, path, section, title})),
      notes.map(({path, frontmatter: {section, title}}) => ({
        project: path.split('/')[1],
        path,
        section,
        title
      })),
      'each item with its project, path, section, and title'
    );

    const takenBy = new Map([['item:p/taken', 'host1/other']]);
    const own = items
      .filter(({project}) => project === 'p')
      .map(item => ({...item, takenBy: takenBy.get(itemResource(item.project, item.path))}));
    t.deepEqual(
      readyIn(own, ['## Arcs, in order\n\n"The first item", and then "The second item".\n']),
      ['The first item', 'The second item'],
      "the free ones' titles, in the plan's order"
    );
  } finally {
    await server.close();
    removeAll(dir);
  }
});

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
  'GET /system/status': {body: {ok: true, allowance: null}},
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

test(
  "handoff.mjs send takes apodictum's command line, and answers with the handoff's own status",
  {timeout: 20_000},
  async t => {
    const dir = scratch();
    let answer = {status: 'created', handoff: {id: 'h1', status: 'open', result: null}};
    const server = await fakeServer({
      'POST /notes/query': {body: {items: []}},
      'POST /handoffs': () => ({body: answer}),
      'PUT /handoffs/h1/artifact': ({body}) => ({
        body: {artifact: {sha256: createHash('sha256').update(body).digest('hex')}}
      })
    });
    const env = hookEnv(dir, server.base, {CLAUDE_CODE_SESSION_ID: 'a1b2c3d4e5f6a7b8'});
    const target = makeRepo(join(dir, 'apodict'));
    const body = join(dir, 'handoff.md');
    const batch = join(dir, 'batch.json');
    writeFileSync(batch, '[]\n');
    const send = () => {
      writeFileSync(body, 'Check these.\n');
      const args = ['send', target, '--kind', 'run-check', '--body-file', body, '--json'];
      return runScript('handoff.mjs', [...args, '--file', batch], env, t.signal);
    };
    try {
      const created = await send();
      t.equal(created.code, 0, created.stderr.trim());
      t.match(JSON.parse(created.stdout), {id: 'h1', status: 'created'});
      t.notOk('next' in JSON.parse(created.stdout), 'nothing is left to say of a new one');

      for (const status of ['done', 'rejected', 'returned']) {
        answer = {status: 'existing', handoff: {id: 'h1', status, result: null}};
        const again = await send();
        t.equal(again.code, 0, again.stderr.trim());
        const {next, ...said} = JSON.parse(again.stdout);
        t.match(said, {id: 'h1', status});
        t.equal(typeof next, 'string', `${status}: what is left to do`);
      }

      server.routes['PUT /handoffs/h1/artifact'] = {status: 413, body: {code: 'artifactTooLarge'}};
      answer = {status: 'created', handoff: {id: 'h1', status: 'open', result: null}};
      const refused = await send();
      t.equal(refused.code, 1);
      t.matchString(refused.stderr, /artifactTooLarge/);
    } finally {
      await server.close();
      removeAll(dir);
    }
  }
);
