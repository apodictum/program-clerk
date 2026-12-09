import test from 'tape-six';
import {spawnSync} from 'node:child_process';
import {readFileSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {hookEnv, makeRepo, removeAll, runHook, scratch} from './helpers.mjs';

const launcherIn = home => join(home, 'state', 'program-clerk', 'mcp-bridge.mjs');

test("a session's start keeps the bridge's launcher, pointing at this copy", async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  const env = hookEnv(home, null);

  await runHook('session-mark.mjs', {session_id: 'aaaa1111beef', cwd: repo, agent_id: 'sub'}, env);
  t.throws(() => statSync(launcherIn(home)), "a sub-agent's start writes nothing");

  const r = await runHook('session-mark.mjs', {session_id: 'aaaa1111beef', cwd: repo}, env);
  t.deepEqual([r.code, r.stdout], [0, ''], 'silent, with no key');
  t.matchString(
    readFileSync(launcherIn(home), 'utf8'),
    /plugins\/program-clerk\/scripts\/mcp-bridge\.mjs/,
    "it names the installed copy's bridge"
  );
  const ran = spawnSync(process.execPath, [launcherIn(home)], {env, encoding: 'utf8'});
  t.deepEqual(
    [ran.status, ran.stderr],
    [1, '[pc] mcp-bridge.mjs takes the MCP address as its argument\n'],
    'and runs it'
  );

  const written = statSync(launcherIn(home)).mtimeMs;
  await new Promise(resolve => setTimeout(resolve, 20));
  await runHook('session-mark.mjs', {session_id: 'aaaa1111beef', cwd: repo}, env);
  t.equal(statSync(launcherIn(home)).mtimeMs, written, 'a launcher already right is left alone');
  removeAll(home);
});
