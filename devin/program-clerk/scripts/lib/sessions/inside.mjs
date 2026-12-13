const unixOf = path => path.replace(/\\/g, '/');

/** Whether a session's working folder is one of `tops`, in any form of their paths, or under one. */
export const isInside = (cwd, tops) =>
  typeof cwd === 'string' &&
  tops.map(unixOf).some(top => unixOf(cwd) === top || unixOf(cwd).startsWith(`${top}/`));
