// The path is kept whole, less an exact `.git`, since GitLab nests groups. An SSH user is `SUB@` on
// GHE.com.

const REMOTE =
  /^(?:[a-z][a-z0-9+.-]*:\/\/(?:[^/@]*@)?([^/:]+)(?::\d*)?\/|(?:[^/:@]*@)?([^/:]+):(?!\/\/))((?:[^/]+\/)*[^/]+?)(?:\.git)?\/?$/i;

/** `{host, path}`, the host lowercase and the path's case kept, or null. */
export const remoteOf = remoteUrl => {
  const m = REMOTE.exec(typeof remoteUrl === 'string' ? remoteUrl.trim() : '');
  return m ? {host: (m[1] ?? m[2]).toLowerCase(), path: m[3]} : null;
};

const OWNER_NAME = /^[^/]+\/[^/]+$/;

/** `remoteOf` for a forge whose repositories are `owner/name` alone, with no groups; null for any other path. */
export const ownerRepoOf = remoteUrl => {
  const remote = remoteOf(remoteUrl);
  return remote !== null && OWNER_NAME.test(remote.path) ? remote : null;
};
