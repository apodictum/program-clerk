// The tokens a person saves for a forge with no CLI that reads its API (Forgejo): one file a host in
// the state folder's `forges/`, mode 600, holding the instance's address and the token. The person
// saves one with `scripts/forge.mjs token set`, in a terminal of their own; the agent never runs it,
// and a token is sent only to the address saved with it.

import {existsSync, readdirSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {fileSafe, readText, stateDir, writePrivate} from './common.mjs';

/** The script that saves a forge's token, as a person types it in a terminal of their own. */
export const FORGE_SCRIPT = fileURLToPath(new URL('../forge.mjs', import.meta.url));

export const forgeTokensDirOf = (env = process.env) => join(stateDir(env), 'forges');

const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

/**
 * An instance's address from what a person types, `host`, `host:port`, or an `http(s)` URL with the
 * path the instance is served under; null for anything else. HTTPS unless the person typed `http://`.
 */
export const instanceOf = text => {
  const typed = String(text ?? '').trim();
  let url;
  try {
    url = new URL(SCHEME.test(typed) ? typed : `https://${typed}`);
  } catch {
    return null;
  }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
  if (url.search || url.hash) return null;
  return {host: url.hostname, url: `${url.origin}${url.pathname.replace(/\/+$/, '')}`};
};

const fileOf = (host, env) => join(forgeTokensDirOf(env), `${fileSafe(host.toLowerCase())}.json`);

/** Saves a token for the instance at `url`, replacing the host's earlier one. */
export const saveForgeToken = ({host, url}, token, env = process.env) =>
  writePrivate(fileOf(host, env), `${JSON.stringify({url, token})}\n`);

/** `{url, token}` saved for `host`, or null when there is none or it can't be read. */
export const forgeTokenOf = (host, env = process.env) => {
  const text = readText(fileOf(host, env));
  if (!text) return null;
  try {
    const {url, token} = JSON.parse(text);
    return typeof url === 'string' && typeof token === 'string' && token ? {url, token} : null;
  } catch {
    return null;
  }
};

/** The hosts with a saved token. */
export const forgeTokenHosts = (env = process.env) => {
  try {
    return readdirSync(forgeTokensDirOf(env))
      .filter(name => name.endsWith('.json'))
      .map(name => name.slice(0, -'.json'.length));
  } catch {
    return [];
  }
};

/** Removes `host`'s token, readable or not; false when there was none. */
export const removeForgeToken = (host, env = process.env) => {
  const file = fileOf(host, env);
  if (!existsSync(file)) return false;
  rmSync(file, {force: true});
  return true;
};
