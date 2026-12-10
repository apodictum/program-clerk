// GitLab behind the forge interface: gitlab.com and a self-managed instance, read through `glab`
// with the host named on every call, signed in by the person's own `glab auth login`.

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

  /**
   * The project a remote names, `{host, path}`, its path whole since groups nest; on a host other
   * than gitlab.com, only one of `servers`, with `server`.
   */
  repoOf: (remoteUrl, {servers = new Set()} = {}) => {
    const remote = remoteOf(remoteUrl);
    if (remote === null || !remote.path.includes('/')) return null;
    if (remote.host === GITLAB_HOST) return remote;
    return servers.has(remote.host) ? {...remote, server: true} : null;
  },

  /** Whether the person's `glab` is signed in to `host`. */
  signedInAt: async (host, {glab = runGlab} = {}) =>
    (await glab(['auth', 'status', '--hostname', host])).code === 0,

  /** `{login}`, or `{problem, message}` when `glab` is missing or signed out of the host. */
  signIn: (host, {glab = runGlab} = {}) => glabLogin(glab, host),

  /** The digest's line when `glab` is missing or signed out. */
  loginLine: cliLoginLine({name: 'GitLab', cli: 'glab'}),

  /** The digest's line for what GitLab has no counterpart for, or is not read. */
  absentLine: absent =>
    absent?.length
      ? 'GitLab has no security advisories, discussions, or watchers, and its vulnerability counts are not read.'
      : null,

  /** The project's entry since its baseline, as the digest and the runs take it. */
  collect: ({host, path, project, tracked, baseline, login, fresh, glab = runGlab}) =>
    collectProject({path, host, project, tracked, baseline, login, fresh, glab})
};
