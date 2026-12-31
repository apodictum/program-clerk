// Read with `fetch` and the person's saved token, since Forgejo's own CLI makes no API calls.

import {FORGE_SCRIPT, forgeTokenOf} from '../forge-tokens.mjs';
import {CODEBERG, collectForgejo, forgejoLogin} from '../forgejo.mjs';
import {ownerRepoOf} from './remote.mjs';

const SCOPES = 'read:repository, read:issue, read:organization, and read:user';

export const absentLineOf = name => absent =>
  absent?.length
    ? `${name} has no security advisories, discussions, or alerts, and its reactions are not read.`
    : null;

/** A remote on the forge's `home`, or on one of `servers`. */
export const repoAt =
  home =>
  (remoteUrl, {servers = new Set()} = {}) => {
    const remote = ownerRepoOf(remoteUrl);
    return remote !== null && (remote.host === home || servers.has(remote.host)) ? remote : null;
  };

export const forge = {
  kind: 'forgejo',
  name: 'Forgejo',
  serverName: 'Forgejo',
  cli: null,
  // No host is Forgejo's own, so the digest always names it.
  host: null,
  item: 'PR',

  repoOf: repoAt(CODEBERG),

  signedInAt: async (host, {env = process.env} = {}) => forgeTokenOf(host, env) !== null,

  signIn: (host, {http = fetch, env = process.env} = {}) => forgejoLogin(host, {http, env}),

  loginLine: (problem, host) =>
    problem === 'missing'
      ? `Forgejo ${host} was not read: no token is saved for it. Make one with the scopes ${SCOPES} on its Settings > Applications page, then save it in a terminal of your own: \`node "${FORGE_SCRIPT}" token set ${host}\`.`
      : `${host} refused the token saved for it: make another on its Settings > Applications page, and save it with \`node "${FORGE_SCRIPT}" token set ${host}\`.`,

  absentLine: absentLineOf('Forgejo'),

  collect: ({
    host,
    path,
    project,
    isOptedIn,
    baseline,
    login,
    fresh,
    http = fetch,
    env = process.env
  }) => collectForgejo({path, host, project, isOptedIn, baseline, login, fresh, http, env})
};
