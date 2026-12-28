// Read through `glab` with the host named on every call, signed in by the person's own `glab auth
// login`.

import {GITLAB_HOST, collectProject, glabLogin, runGlab} from '../gitlab.mjs';
import {cliLoginLine} from './github.mjs';
import {remoteOf} from './remote.mjs';

export const forge = {
  kind: 'gitlab',
  name: 'GitLab',
  serverName: 'GitLab',
  cli: 'glab',
  host: GITLAB_HOST,
  item: 'MR',

  // The path whole, since groups nest; a host other than gitlab.com only as one of `servers`, with
  // `server`.
  repoOf: (remoteUrl, {servers = new Set()} = {}) => {
    const remote = remoteOf(remoteUrl);
    if (remote === null || !remote.path.includes('/')) return null;
    if (remote.host === GITLAB_HOST) return remote;
    return servers.has(remote.host) ? {...remote, server: true} : null;
  },

  signedInAt: async (host, {glab = runGlab} = {}) =>
    (await glab(['auth', 'status', '--hostname', host])).code === 0,

  signIn: (host, {glab = runGlab} = {}) => glabLogin(glab, host),

  loginLine: cliLoginLine({name: 'GitLab', cli: 'glab'}),

  absentLine: absent =>
    absent?.length
      ? 'GitLab has no security advisories, discussions, or watchers, and its vulnerability counts are not read.'
      : null,

  collect: ({host, path, project, isOptedIn, baseline, login, fresh, glab = runGlab}) =>
    collectProject({path, host, project, isOptedIn, baseline, login, fresh, glab})
};
