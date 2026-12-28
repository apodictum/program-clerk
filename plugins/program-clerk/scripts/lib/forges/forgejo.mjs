// Read with `fetch` and the person's saved token, since Forgejo's own CLI makes no API calls.

import {FORGE_SCRIPT, forgeTokenOf} from '../forge-tokens.mjs';
import {CODEBERG, collectForgejo, forgejoLogin} from '../forgejo.mjs';
import {remoteOf} from './remote.mjs';

const OWNER_NAME = /^[^/]+\/[^/]+$/;
const SCOPES = 'read:repository, read:issue, read:organization, and read:user';

export const forge = {
  kind: 'forgejo',
  name: 'Forgejo',
  serverName: 'Forgejo',
  cli: null,
  // No host is Forgejo's own, so the digest always names it.
  host: null,
  item: 'PR',

  repoOf: (remoteUrl, {servers = new Set()} = {}) => {
    const remote = remoteOf(remoteUrl);
    if (remote === null || !OWNER_NAME.test(remote.path)) return null;
    return remote.host === CODEBERG || servers.has(remote.host) ? remote : null;
  },

  signedInAt: async (host, {env = process.env} = {}) => forgeTokenOf(host, env) !== null,

  signIn: (host, {http = fetch, env = process.env} = {}) => forgejoLogin(host, {http, env}),

  loginLine: (problem, host) =>
    problem === 'missing'
      ? `Forgejo ${host} was not read: no token is saved for it. Make one with the scopes ${SCOPES} on its Settings > Applications page, then save it in a terminal of your own: \`node "${FORGE_SCRIPT}" token set ${host}\`.`
      : `${host} refused the token saved for it: make another on its Settings > Applications page, and save it with \`node "${FORGE_SCRIPT}" token set ${host}\`.`,

  absentLine: absent =>
    absent?.length
      ? 'Forgejo has no security advisories, discussions, or alerts, and its reactions are not read.'
      : null,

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
