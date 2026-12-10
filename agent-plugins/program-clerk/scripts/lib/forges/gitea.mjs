// Gitea behind the forge interface: gitea.com and a self-hosted instance, read through `gt` (Gitea
// 28 and later), with the instance named on every call, signed in by the person's own
// `gt auth login`, so no key sits in the agent's shell.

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

  /** The repository a remote names, `{host, path}`: on gitea.com, or on one of `servers`. */
  repoOf: (remoteUrl, {servers = new Set()} = {}) => {
    const remote = remoteOf(remoteUrl);
    if (remote === null || !OWNER_NAME.test(remote.path)) return null;
    return remote.host === GITEA_HOST || servers.has(remote.host) ? remote : null;
  },

  /** Whether the person's gt keeps an account on `host`. */
  signedInAt: async (host, {gt = runGt} = {}) => (await gtInstanceOf(host, gt)) !== null,

  /** `{login}`, or `{problem, message}` when gt is missing or signed out of the instance. */
  signIn: async (host, {gt = runGt} = {}) =>
    giteaLogin((await gtInstanceOf(host, gt)) ?? `https://${host}`, gt),

  /** The digest's line when gt is missing or signed out. */
  loginLine: cliLoginLine({name: 'Gitea', cli: 'gt', flag: '--host'}),

  /** The digest's line for what Gitea has no counterpart for, or is not read. */
  absentLine: absent =>
    absent?.length
      ? 'Gitea has no security advisories, discussions, or alerts, and its reactions are not read.'
      : null,

  /** The repository's entry since its baseline, as the digest and the runs take it. */
  collect: ({host, path, project, tracked, baseline, login, fresh, gt = runGt}) =>
    collectGitea({path, host, project, tracked, baseline, login, fresh, gt})
};
