// GitHub behind the forge interface: github.com, GitHub Enterprise Cloud with data residency
// (`*.ghe.com`), and GitHub Enterprise Server, each read through `gh` with the host named on every
// call, signed in by the person's own `gh auth login`, so no key sits in the agent's shell.

import {GITHUB_HOST, collectRepo, ghLogin, repoOfRemote, runGh} from '../github.mjs';
import {remoteOf} from './remote.mjs';

const CLOUD = /\.ghe\.com$/i;
const OWNER_NAME = /^[^/]+\/[^/]+$/;

/** A remote's host, lowercase, or null. */
export const hostOfRemote = remoteUrl => remoteOf(remoteUrl)?.host ?? null;

/**
 * The Enterprise Server hosts a remote may be on: its host, when the project's trackers name it on a
 * `github` entry or the person's `gh` is signed in to it; none for github.com and GHE.com.
 */
export const serverHostsOf = async (remoteUrl, trackers, gh = runGh) => {
  const host = hostOfRemote(remoteUrl);
  if (host === null || host === GITHUB_HOST || CLOUD.test(host)) return new Set();
  const declared = (trackers?.trackers ?? []).some(t => t.kind === 'github' && t.host === host);
  if (declared) return new Set([host]);
  const status = await gh(['auth', 'status', '--hostname', host]);
  return status.code === 0 ? new Set([host]) : new Set();
};

export const forge = {
  kind: 'github',

  /**
   * The repository a remote names, `{host, path}`, with `server` on an Enterprise Server host, one
   * of `servers`; null for a host GitHub isn't known to serve.
   */
  repoOf: (remoteUrl, {servers = new Set()} = {}) => {
    const dotcom = repoOfRemote(remoteUrl);
    if (dotcom) return {host: GITHUB_HOST, path: `${dotcom.owner}/${dotcom.name}`};
    const remote = remoteOf(remoteUrl);
    if (remote === null || !OWNER_NAME.test(remote.path)) return null;
    const {host, path} = remote;
    const server = servers.has(host);
    if (!server && !CLOUD.test(host)) return null;
    return {host, path, ...(server ? {server} : {})};
  },

  /** `{login}`, or `{problem, message}` when `gh` is missing or signed out of the host. */
  signIn: (host, {gh = runGh} = {}) => ghLogin(gh, host),

  /** The repository's entry since its baseline, as the digest and the runs take it. */
  collect: ({host, path, server = false, project, tracked, baseline, login, gh = runGh}) => {
    const [owner, name] = path.split('/');
    return collectRepo({owner, name, host, server, project, tracked, baseline, ghUser: login, gh});
  }
};
