// The forges a checkout's remote can live on, each behind one interface: `repoOf`, `signIn`, and
// `collect` (the forge layer's design). github.com is the one adapter so far.

import {forge as github} from './github.mjs';

const FORGES = [github];

/** The forge and repository a remote names, `{forge, host, path}`, or null for none it reads. */
export const forgeOfRemote = remoteUrl => {
  for (const forge of FORGES) {
    const repo = forge.repoOf(remoteUrl);
    if (repo) return {forge, ...repo};
  }
  return null;
};
