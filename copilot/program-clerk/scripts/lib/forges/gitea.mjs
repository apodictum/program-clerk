// Read through `gt`, from Gitea 28, signed in by the person's own `gt auth login`, so no key sits
// in the agent's shell.

import {GITEA_HOST, collectGitea, giteaLogin, gtInstanceOf, runGt} from '../forgejo.mjs';
import {cliLoginLine} from './github.mjs';
import {remoteOf} from './remote.mjs';

const OWNER_NAME = /^[^/]+\/[^/]+$/;

export const forge = {
  kind: 'gitea',
  name: 'Gitea',
  serverName: 'Gitea',
  cli: 'gt',
  // No host is Gitea's own, so the digest always names it.
  host: null,
  item: 'PR',

  repoOf: (remoteUrl, {servers = new Set()} = {}) => {
    const remote = remoteOf(remoteUrl);
    if (remote === null || !OWNER_NAME.test(remote.path)) return null;
    return remote.host === GITEA_HOST || servers.has(remote.host) ? remote : null;
  },

  signedInAt: async (host, {gt = runGt} = {}) => (await gtInstanceOf(host, gt)) !== null,

  signIn: async (host, {gt = runGt} = {}) =>
    giteaLogin((await gtInstanceOf(host, gt)) ?? `https://${host}`, gt),

  loginLine: cliLoginLine({name: 'Gitea', cli: 'gt', flag: '--host'}),

  absentLine: absent =>
    absent?.length
      ? 'Gitea has no security advisories, discussions, or alerts, and its reactions are not read.'
      : null,

  collect: ({host, path, project, isOptedIn, baseline, login, fresh, gt = runGt}) =>
    collectGitea({path, host, project, isOptedIn, baseline, login, fresh, gt})
};
