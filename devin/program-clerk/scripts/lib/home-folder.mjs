// The person's home folder, as `homedir` finds it, from the environment a caller has.

import {homedir} from 'node:os';

export const homeFolderOf = env =>
  env[process.platform === 'win32' ? 'USERPROFILE' : 'HOME'] || homedir();
