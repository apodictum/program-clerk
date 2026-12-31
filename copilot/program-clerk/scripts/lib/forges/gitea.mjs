// Read through `gt`, from Gitea 28, signed in by the person's own `gt auth login`, so no key sits
// in the agent's shell.

import {GITEA_HOST, collectGitea, giteaLogin, gtInstanceOf, runGt} from '../forgejo.mjs';
import {absentLineOf, repoAt} from './forgejo.mjs';
import {cliLoginLine} from './github.mjs';

export const forge = {
  kind: 'gitea',
  name: 'Gitea',
  serverName: 'Gitea',
  cli: 'gt',
  // No host is Gitea's own, so the digest always names it.
  host: null,
  item: 'PR',

  repoOf: repoAt(GITEA_HOST),

  signedInAt: async (host, {gt = runGt} = {}) => (await gtInstanceOf(host, gt)) !== null,

  signIn: async (host, {gt = runGt} = {}) =>
    giteaLogin((await gtInstanceOf(host, gt)) ?? `https://${host}`, gt),

  loginLine: cliLoginLine({name: 'Gitea', cli: 'gt', flag: '--host'}),

  absentLine: absentLineOf('Gitea'),

  collect: ({host, path, project, isOptedIn, baseline, login, fresh, gt = runGt}) =>
    collectGitea({path, host, project, isOptedIn, baseline, login, fresh, gt})
};
