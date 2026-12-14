// The files an `apply_patch` patch names. The edit gate sees these alone, so this reads every header the
// agents' own parsers take: Codex's trims each one, and Copilot's does, and ends a line at a bare
// carriage return too.

const HEADER = /^[\s\u0085]*\*\*\* (?:(?:Add|Update|Delete) File|Move to):(.+)$/s;

export const patchedPaths = patch =>
  typeof patch === 'string'
    ? patch
        .split(/\r\n?|\n/)
        .map(line => HEADER.exec(line)?.[1].trim())
        .filter(Boolean)
    : [];
