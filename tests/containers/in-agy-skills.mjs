// Runs inside the Antigravity test image for agy-skills.sh: the plugin from a commit of the mounted
// checkout, less its MCP server, and two signed-in sessions against a stand-in API that run skills
// whose steps are the plugin's scripts: `/pickup` (the digest) and the queue skill's list. The
// sessions may run `node` and no other command, granted for the session alone. Prints each reply and
// the requests that only the script makes, which show it ran from the path the skill names.

import {rmSync} from 'node:fs';
import {join} from 'node:path';
import {fakeServer} from '../helpers.mjs';
import {makeSandbox, pluginTree, run, session} from './setup.mjs';

// Asks agy to run commands outside its terminal sandbox, which fails under Docker's seccomp filter;
// one run sandboxed a command anyway, so agy-skills.sh lifts the filter too.
const SETTINGS = JSON.stringify({
  enableTerminalSandbox: false,
  permissions: {allow: ['command(node)']}
});
const PROJECT = 'pc-test-sandbox';
// The project's state as the server shapes it, with nothing in it.
const STATE = {
  project: {
    found: true,
    name: PROJECT,
    logs: [],
    sessions: {unlogged: []},
    notices: [],
    changes: null,
    handoffs: {open: [], returned: []}
  },
  stalls: null
};

const skill = async (label, prompt, ranScript, cwd) => {
  const api = await fakeServer({
    'GET /system/resume-brief': {body: {}},
    'POST /system/resume-project': {body: STATE},
    'POST /notes/query': {body: {items: []}}
  });
  const result = await session(['-p', prompt, '--settings', SETTINGS], {
    cwd,
    command: 'agy',
    env: {PROGRAM_CLERK_URL: api.base, PROGRAM_CLERK_KEY: 'fake-key'}
  });
  console.log(`\n== ${label}: agy -p ${result.signal ?? `exit ${result.code}`}`);
  console.log(result.out.trim().replace(/^/gm, '  '));
  const ran = api.requests.filter(ranScript);
  console.log(
    `  the script's requests: ${ran.map(r => `${r.method} ${r.url}`).join(', ') || 'none'}`
  );
  await api.close();
};

const plugin = join(pluginTree(process.env.REF), 'plugins', 'program-clerk');
rmSync(join(plugin, 'mcp_config.json'));
console.log('agy:', run('agy', ['--version']));
console.log(run('agy', ['plugin', 'install', plugin]));
try {
  const cwd = makeSandbox(PROJECT);
  await skill('/pickup', '/pickup', r => r.path === '/system/resume-project', cwd);
  await skill(
    'the queue skill',
    "List this project's queue with the queue skill, then stop.",
    r => r.path === '/notes/query' && r.json?.folder === `projects/${PROJECT}/queue`,
    cwd
  );
} finally {
  console.log(`\n${run('agy', ['plugin', 'uninstall', 'program-clerk'])}`);
}
