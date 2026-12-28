// What the launcher lets run outside a sandbox, on an approval the person gave once. A git command
// runs the programs its repository's configuration names, and the agent can make a repository
// anywhere it writes, but can't change the one its session opened in: so the scripts run there
// alone, and git is never asked where that is, since a repository can name any folder its own.

import {fileURLToPath} from 'node:url';
import {gitFolderOf} from './checkout.mjs';
import {isLaunched, openedIn, scriptOf} from './sandbox.mjs';

const SCRIPTS = new URL('../', import.meta.url);

/** The address of the script to import, the process set up as if `node` had started it. */
export const enter = ([script = '', ...args], {env = process.env, proc = process} = {}) => {
  const name = scriptOf(script);
  const top = openedIn(env);
  if (!name || !isLaunched(name, args, env, top))
    throw new Error(
      `[pc] run.mjs does not run ${name ? `\`${[name, ...args].join(' ')}\`` : 'nothing'}: run that script by its own path, and ask the person for that one command.`
    );
  if (!top || gitFolderOf(proc.cwd()) !== top)
    throw new Error(
      `[pc] run.mjs runs in the checkout the session opened in alone, ${top || 'and this session has none on record'}: in any other folder, run the script by its own path, and ask the person for that one command.`
    );
  // From here a repository made under the folder it was started in changes nothing.
  proc.chdir(top);
  const {href} = new URL(`${name}.mjs`, SCRIPTS);
  proc.argv.splice(1, proc.argv.length, fileURLToPath(href), ...args);
  return href;
};
