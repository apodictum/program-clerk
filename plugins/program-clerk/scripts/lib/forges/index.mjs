// The forges a checkout's remote can live on, each behind one interface: `repoOf`, `signIn`, and
// `collect` (the forge layer's design). GitHub's, for github.com and GitHub Enterprise, is the one so
// far.

import {forge as github} from './github.mjs';

const FORGES = [github];

/**
 * The forge and repository a remote names, `{forge, host, path}`, or null for none it reads;
 * `servers` are the GitHub Enterprise Server hosts known for it (`serverHostsOf`).
 */
export const forgeOfRemote = (remoteUrl, {servers} = {}) => {
  for (const forge of FORGES) {
    const repo = forge.repoOf(remoteUrl, {servers});
    if (repo) return {forge, ...repo};
  }
  return null;
};
