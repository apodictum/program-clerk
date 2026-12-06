// GitHub behind the forge interface: github.com, GitHub Enterprise Cloud with data residency
// (`*.ghe.com`), and GitHub Enterprise Server, each read through `gh` with the host named on every
// call, signed in by the person's own `gh auth login`, so no key sits in the agent's shell.

import {GITHUB_HOST, collectRepo, ghLogin, repoOfRemote, runGh} from '../github.mjs';
import {remoteOf} from './remote.mjs';

const CLOUD = /\.ghe\.com$/i;

/**
 * The digest's line when a forge's CLI is missing or has no login for `host`, which is absent for
 * the forge's own host; `flag` is the CLI's option naming a host.
 */
export const cliLoginLine =
  ({name, cli, flag = '--hostname'}) =>
  (problem, host) => {
    if (problem === 'missing') {
      return `${name} was not read: the ${cli} command is not installed on this machine.`;
    }
    const at = host ? ` ${flag} ${host}` : '';
    return `${cli} has no valid login${host ? ` for ${host}` : ''} on this machine: run \`${cli} auth login${at}\`.`;
  };
const OWNER_NAME = /^[^/]+\/[^/]+$/;

/** A remote's host, lowercase, or null. */
export const hostOfRemote = remoteUrl => remoteOf(remoteUrl)?.host ?? null;

export const forge = {
  kind: 'github',
  name: 'GitHub',
  serverName: 'GitHub Enterprise',
  cli: 'gh',
  host: GITHUB_HOST,
  item: 'PR',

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

  /** Whether the person's `gh` is signed in to `host`. */
  signedInAt: async (host, {gh = runGh} = {}) =>
    (await gh(['auth', 'status', '--hostname', host])).code === 0,

  /** `{login}`, or `{problem, message}` when `gh` is missing or signed out of the host. */
  signIn: (host, {gh = runGh} = {}) => ghLogin(gh, host),

  /** The digest's line when `gh` is missing or signed out. */
  loginLine: cliLoginLine({name: 'GitHub', cli: 'gh'}),

  /** The digest's line for what an Enterprise Server lacks. */
  absentLine: absent =>
    absent?.includes('advisories')
      ? 'Enterprise Server has no security advisories, so none are read.'
      : null,

  /** The repository's entry since its baseline, as the digest and the runs take it. */
  collect: ({host, path, server = false, project, tracked, baseline, login, fresh, gh = runGh}) => {
    const [owner, name] = path.split('/');
    return collectRepo({
      owner,
      name,
      host,
      server,
      project,
      tracked,
      baseline,
      ghUser: login,
      lean: true,
      fresh,
      gh
    });
  }
};
