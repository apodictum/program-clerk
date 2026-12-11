// The forges a checkout's remote can live on, each behind one interface: `repoOf`, `signedInAt`,
// `signIn`, `collect`, and the words the digest uses for it (the forge layer's design).

import {forge as forgejo} from './forgejo.mjs';
import {forge as gitea} from './gitea.mjs';
import {forge as github} from './github.mjs';
import {forge as gitlab} from './gitlab.mjs';
import {remoteOf} from './remote.mjs';

// A saved Forgejo token is a file read, so it is looked for before a CLI's check starts a process.
const FORGES = [forgejo, github, gitlab, gitea];
const BY_KIND = new Map(FORGES.map(forge => [forge.kind, forge]));

/** The forge of a kind, GitHub's for one the plugin has no adapter for. */
export const forgeOf = kind => BY_KIND.get(kind) ?? github;

/**
 * The forge and repository a remote names, `{forge, host, path}`, or null for none it reads;
 * `servers` maps a forge's kind to the self-hosted hosts known to run it.
 */
export const forgeOfRemote = (remoteUrl, {servers = {}} = {}) => {
  for (const forge of FORGES) {
    const repo = forge.repoOf(remoteUrl, {servers: servers[forge.kind]});
    if (repo) return {forge, ...repo};
  }
  return null;
};

/**
 * `forgeOfRemote`, with a host its address doesn't place found as the project's trackers declare
 * it, `{kind, host}`, else as the person's own logins name it: a saved Forgejo token, then one
 * `auth status` call a CLI. `cli` holds each forge's runner and the environment,
 * `{gh, glab, gt, http, env}`.
 */
export const placeRemote = async (remoteUrl, trackers, cli = {}) => {
  const known = forgeOfRemote(remoteUrl);
  if (known !== null) return known;
  const host = remoteOf(remoteUrl)?.host;
  if (host === undefined) return null;
  const at = kind => forgeOfRemote(remoteUrl, {servers: {[kind]: new Set([host])}});
  const declared = (trackers?.trackers ?? []).find(t => t.host === host && BY_KIND.has(t.kind));
  if (declared !== undefined) return at(declared.kind);
  for (const forge of FORGES) if (await forge.signedInAt(host, cli)) return at(forge.kind);
  return null;
};
