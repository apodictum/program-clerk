// Syntax and imports any Node.js that loads a module takes, so a start can say when this one is too
// old for the rest of the plugin.

export const NODE_MIN = 22;

export const oldNodeLine = (version = process.versions.node) =>
  Number(version.split('.')[0]) >= NODE_MIN
    ? ''
    : `[pc] Node.js ${version} runs Program Clerk's hooks and scripts here, and they need Node.js ${NODE_MIN} or later: some, such as /wrap's, fail, and others do nothing. Tell the person: install Node.js ${NODE_MIN} or later from https://nodejs.org, make it the \`node\` on your PATH, then start a new session.`;

export const missingGit = error => Boolean(error.cause && error.cause.code === 'ENOENT');
