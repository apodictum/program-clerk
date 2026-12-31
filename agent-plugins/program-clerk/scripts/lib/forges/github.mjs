// github.com, `*.ghe.com`, and Enterprise Server, read through `gh` with the host named on every
// call, signed in by the person's own `gh auth login`, so no key sits in the agent's shell.

import {ALERT_NAMES, GITHUB_HOST, collectRepo, ghLogin, runGh} from '../github.mjs';
import {ownerRepoOf, remoteOf} from './remote.mjs';

const CLOUD = /\.ghe\.com$/i;

// `host` is absent for the forge's own host; `flag` is the CLI's option naming one.
export const cliLoginLine =
  ({name, cli, flag = '--hostname'}) =>
  (problem, host) => {
    if (problem === 'missing') {
      return `${name} was not read: the ${cli} command is not installed on this machine.`;
    }
    const at = host ? ` ${flag} ${host}` : '';
    return `${cli} has no valid login${host ? ` for ${host}` : ''} on this machine: run \`${cli} auth login${at}\`.`;
  };

export const hostOfRemote = remoteUrl => remoteOf(remoteUrl)?.host ?? null;

export const forge = {
  kind: 'github',
  name: 'GitHub',
  serverName: 'GitHub Enterprise',
  cli: 'gh',
  host: GITHUB_HOST,
  item: 'PR',

  // `server` on an Enterprise Server host, one of `servers`; null for a host GitHub isn't known to
  // serve.
  repoOf: (remoteUrl, {servers = new Set()} = {}) => {
    const remote = ownerRepoOf(remoteUrl);
    if (remote === null || remote.host === GITHUB_HOST) return remote;
    const {host, path} = remote;
    const server = servers.has(host);
    if (!server && !CLOUD.test(host)) return null;
    return {host, path, ...(server ? {server} : {})};
  },

  signedInAt: async (host, {gh = runGh} = {}) =>
    (await gh(['auth', 'status', '--hostname', host])).code === 0,

  signIn: (host, {gh = runGh} = {}) => ghLogin(gh, host),

  loginLine: cliLoginLine({name: 'GitHub', cli: 'gh'}),

  absentLine: absent => {
    if (!absent?.includes('advisories')) return null;
    const lists = absent.filter(kind => kind in ALERT_NAMES).map(kind => `${ALERT_NAMES[kind]}s`);
    const gave = lists.length > 0 ? `, and gave no ${lists.join(' or ')}` : '';
    return `Enterprise Server has no security advisories${gave}, so none are read.`;
  },

  collect: ({
    host,
    path,
    server = false,
    project,
    isOptedIn,
    baseline,
    login,
    fresh,
    gh = runGh
  }) => {
    const [owner, name] = path.split('/');
    return collectRepo({
      owner,
      name,
      host,
      server,
      project,
      isOptedIn,
      baseline,
      ghUser: login,
      lean: true,
      fresh,
      gh
    });
  }
};
