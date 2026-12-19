import {spawnSync} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'tape-six';
import {removeAll, scratch} from './helpers.mjs';

const at = path => fileURLToPath(new URL(`../${path}`, import.meta.url));
const COMMAND = [at('node_modules/oxlint/bin/oxlint'), '-c', at('.oxlintrc.json'), '-f', 'json'];

test('the lint names what no module has bound, and passes what Node gives every module', t => {
  const dir = scratch();
  const file = join(dir, 'module.mjs');
  const lint = names => {
    writeFileSync(file, `export default () => [${names.join(', ')}];\n`);
    const {status, stdout} = spawnSync(process.execPath, [...COMMAND, file], {encoding: 'utf8'});
    const found = JSON.parse(stdout).diagnostics.map(({message}) => /'([^']+)'/.exec(message)?.[1]);
    return {status, found: found.toSorted()};
  };
  const browsers = ['event', 'name', 'open', 'status'];
  const commonJs = ['__dirname', '__filename', 'exports', 'module', 'require'];
  const unbound = ['nowhere', ...browsers, ...commonJs].toSorted();
  t.deepEqual(lint(unbound), {status: 1, found: unbound});
  const given = ['Buffer', 'URL', 'WebSocket', 'fetch', 'navigator', 'process', 'structuredClone'];
  t.deepEqual(lint(given), {status: 0, found: []});
  removeAll(dir);
});
