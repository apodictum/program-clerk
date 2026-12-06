// A remote's host and whole path, for every forge: `https://`, `ssh://`, and git's `user@host:path`,
// whose user is `SUB@` on GHE.com. GitLab nests a project's path in subgroups, so the path is kept
// whole, less an exact `.git`.

const REMOTE =
  /^(?:[a-z][a-z0-9+.-]*:\/\/(?:[^/@]*@)?([^/:]+)(?::\d*)?\/|(?:[^/:@]*@)?([^/:]+):(?!\/\/))((?:[^/]+\/)*[^/]+?)(?:\.git)?\/?$/i;

/** `{host, path}`, the host lowercase and the path's case kept, or null. */
export const remoteOf = remoteUrl => {
  const m = REMOTE.exec(typeof remoteUrl === 'string' ? remoteUrl.trim() : '');
  return m ? {host: (m[1] ?? m[2]).toLowerCase(), path: m[3]} : null;
};
