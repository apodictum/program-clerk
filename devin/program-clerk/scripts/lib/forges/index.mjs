// Each forge behind one interface: `repoOf` a remote, `signedInAt` a host, `signIn` (`{login}`, or
// `{problem, message}`), `collect`, and the digest's words for it.

import {forge as forgejo} from './forgejo.mjs';
import {forge as gitea} from './gitea.mjs';
import {forge as github} from './github.mjs';
import {forge as gitlab} from './gitlab.mjs';
import {remoteOf} from './remote.mjs';

// A saved Forgejo token is a file read, so it is looked for before a CLI's check starts a process.
const FORGES = [forgejo, github, gitlab, gitea];
const BY_KIND = new Map(FORGES.map(forge => [forge.kind, forge]));

export const FORGE_KINDS = FORGES.map(forge => forge.kind);

/** The forge of a kind, GitHub's for one the plugin has no adapter for. */
export const forgeOf = kind => BY_KIND.get(kind) ?? github;

// Null for a remote no forge reads. `servers` maps a forge's kind to the self-hosted hosts known to
// run it.
export const forgeOfRemote = (remoteUrl, {servers = {}} = {}) => {
  for (const forge of FORGES) {
    const repo = forge.repoOf(remoteUrl, {servers: servers[forge.kind]});
    if (repo) return {forge, ...repo};
  }
  return null;
};

// A host its address doesn't place goes by the project's trackers (`{kind, host}`), else by the
// person's own logins: a saved Forgejo token, then one `auth status` call a CLI.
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
