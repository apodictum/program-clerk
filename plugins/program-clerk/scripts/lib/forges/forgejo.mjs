// Forgejo behind the forge interface: Codeberg and a self-hosted instance, read with `fetch` and the
// token the person saved for its host (`scripts/forge.mjs token set`), since Forgejo's own CLI makes
// no API calls.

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

  /** The repository a remote names, `{host, path}`: on Codeberg, or on one of `servers`. */
  repoOf: (remoteUrl, {servers = new Set()} = {}) => {
    const remote = remoteOf(remoteUrl);
    if (remote === null || !OWNER_NAME.test(remote.path)) return null;
    return remote.host === CODEBERG || servers.has(remote.host) ? remote : null;
  },

  /** Whether the person saved a token for `host`: a file read, no process started. */
  signedInAt: async (host, {env = process.env} = {}) => forgeTokenOf(host, env) !== null,

  /** `{login}`, or `{problem, message}` with no token saved or one the instance refuses. */
  signIn: (host, {http = fetch, env = process.env} = {}) => forgejoLogin(host, {http, env}),

  /** The digest's line when no token is saved for `host`, or it refuses the one saved. */
  loginLine: (problem, host) =>
    problem === 'missing'
      ? `Forgejo ${host} was not read: no token is saved for it. Make one with the scopes ${SCOPES} on its Settings > Applications page, then save it in a terminal of your own: \`node "${FORGE_SCRIPT}" token set ${host}\`.`
      : `${host} refused the token saved for it: make another on its Settings > Applications page, and save it with \`node "${FORGE_SCRIPT}" token set ${host}\`.`,

  /** The digest's line for what Forgejo has no counterpart for, or is not read. */
  absentLine: absent =>
    absent?.length
      ? 'Forgejo has no security advisories, discussions, or alerts, and its reactions are not read.'
      : null,

  /** The repository's entry since its baseline, as the digest and the runs take it. */
  collect: ({
    host,
    path,
    project,
    tracked,
    baseline,
    login,
    fresh,
    http = fetch,
    env = process.env
  }) => collectForgejo({path, host, project, tracked, baseline, login, fresh, http, env})
};
