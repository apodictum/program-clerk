// github.com behind the forge interface: a repository's threads read through `gh`, signed in by the
// person's own `gh auth login`, so no key sits in the agent's shell.

import {collectRepo, ghLogin, repoOfRemote, runGh} from '../github.mjs';

const HOST = 'github.com';

export const forge = {
  kind: 'github',

  /** The repository a remote names on this forge, `{host, path}`, or null. */
  repoOf: remoteUrl => {
    const target = repoOfRemote(remoteUrl);
    return target && {host: HOST, path: `${target.owner}/${target.name}`};
  },

  /** `{login}`, or `{problem, message}` when `gh` is missing or signed out. */
  signIn: (_host, {gh = runGh} = {}) => ghLogin(gh),

  /** The repository's entry since its baseline, as the digest and the runs take it. */
  collect: ({path, project, tracked, baseline, login, gh = runGh}) => {
    const [owner, name] = path.split('/');
    return collectRepo({owner, name, project, tracked, baseline, ghUser: login, gh});
  }
};
