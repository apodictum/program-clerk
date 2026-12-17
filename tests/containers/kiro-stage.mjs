// What the stages in Kiro's CLI share.

import {writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {run} from './setup.mjs';

export const KIRO = join(homedir(), '.local', 'bin', 'kiro-cli');

// The installer downloads with a curl of its own, which would wait out a stall for ever.
const CURLRC = ['connect-timeout = 20', 'speed-limit = 1024', 'speed-time = 30', 'retry = 3', ''];

export const installKiro = () => {
  writeFileSync(join(homedir(), '.curlrc'), CURLRC.join('\n'));
  run('bash', ['-c', 'curl -fsSL https://cli.kiro.dev/install | bash -s -- --no-modify-path'], {
    timeout: 900_000
  });
  console.log('kiro-cli:', run(KIRO, ['--version']));
};
