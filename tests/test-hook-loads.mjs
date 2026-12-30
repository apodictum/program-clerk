// What a hook loads before its first line runs, by the imports that stand at a file's top.

import test from 'tape-six';
import {execFileSync} from 'node:child_process';
import {readFileSync, readdirSync} from 'node:fs';
import {basename} from 'node:path';
import {HARNESSES, harnessOf} from '../plugins/program-clerk/scripts/lib/harness.mjs';
import {NO_HOME} from './helpers.mjs';

const SCRIPTS = new URL('../plugins/program-clerk/scripts/', import.meta.url);
const IMPORT = /^(?:import|export)\s(?:[^;']*?\sfrom\s+)?'(\.[^']+)'/gm;

const loadedBy = (url, seen = new Set()) => {
  if (seen.has(url.href)) return seen;
  seen.add(url.href);
  for (const [, path] of readFileSync(url, 'utf8').matchAll(IMPORT))
    loadedBy(new URL(path, url), seen);
  return seen;
};
const filesOf = path => [...loadedBy(new URL(path, SCRIPTS))].map(href => basename(href)).slice(1);

const LIB = readdirSync(new URL('lib/', SCRIPTS));
const HOMES = LIB.filter(name => name.endsWith('-home.mjs'));

test('a hook that runs at each tool call loads only what its common path uses', t => {
  t.ok(HOMES.length > 1 && LIB.includes('http.mjs'), 'the files are where this looks');
  const rare = [...HOMES, 'http.mjs', 'project.mjs', 'reflect-hold.mjs', 'skill-folder.mjs'];
  for (const hook of ['after-tool.mjs', 'lease-gate.mjs']) {
    const files = filesOf(`hooks/${hook}`);
    t.ok(files.includes('lease.mjs'), `${hook}: its imports are followed`);
    t.deepEqual(
      rare.filter(name => files.includes(name)),
      [],
      `${hook} loads none of the rest`
    );
  }
});

test('a hook that runs at each prompt loads nothing of the plugin before it knows its own', t => {
  for (const hook of ['pair.mjs', 'digest.mjs']) t.deepEqual(filesOf(`hooks/${hook}`), [], hook);
});

test("no hook loads what a script's request alone uses", t => {
  for (const hook of readdirSync(new URL('hooks/', SCRIPTS)))
    if (hook !== 'digest-prepare.mjs') t.notOk(filesOf(`hooks/${hook}`).includes('http.mjs'), hook);
});

test("a harness's reader never imports harness.mjs, which waits for it", t => {
  for (const home of HOMES) t.notOk(filesOf(`lib/${home}`).includes('harness.mjs'), home);
});

// In a process of its own, as a hook runs: this one has every harness's reader.
const asksOf = async () => {
  const {harnessOf} = await import(process.env.HARNESS_MODULE);
  const {sessionOfId, consent} = harnessOf();
  const id = '00000000-0000-4000-8000-000000000000';
  const payload = {session_id: id, call_id: 'c', cwd: '/', hook_event_name: 'PermissionRequest'};
  sessionOfId?.(id, process.env);
  consent?.canAsk(payload, process.env);
  consent?.yields?.(payload, process.env);
  consent?.goesOn?.({...payload, prompt: 'yes'});
  console.log('asked');
};

test("a hook has its own harness's reader", t => {
  const env = {
    ...process.env,
    ...NO_HOME,
    HARNESS_MODULE: new URL('lib/harness.mjs', SCRIPTS).href
  };
  const reading = HARNESSES.filter(name => {
    const {sessionOfId, consent} = harnessOf([`--harness=${name}`], {});
    return sessionOfId || consent;
  });
  t.ok(reading.length > 5, 'most adapters read files of their harness');
  for (const name of reading) {
    const args = ['--input-type=module', '-e', `await (${asksOf})()`, '--', `--harness=${name}`];
    t.equal(execFileSync(process.execPath, args, {env, encoding: 'utf8'}).trim(), 'asked', name);
  }
});
