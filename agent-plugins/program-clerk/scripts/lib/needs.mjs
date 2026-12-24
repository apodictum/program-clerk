// Syntax and imports any Node.js that loads a module takes, so a start can say when this one is too
// old for the rest of the plugin.

export const NODE_MIN = 22;

export const oldNodeLine = (version = process.versions.node) =>
  Number(version.split('.')[0]) >= NODE_MIN
    ? ''
    : `[pc] Node.js ${version} runs Program Clerk's hooks and scripts here, and they need Node.js ${NODE_MIN} or later: some, such as /wrap's, fail, and others do nothing. Tell the person: install Node.js ${NODE_MIN} or later from https://nodejs.org, make it the \`node\` on your PATH, then start a new session.`;

/** The same for the person's screen, in the few words a toast holds. */
export const OLD_NODE_ON_SCREEN = `Node.js here is too old. Install version ${NODE_MIN} or later, then start a new session.`;

const asContext = line => ({
  hookSpecificOutput: {hookEventName: 'SessionStart', additionalContext: line}
});
const withScreen = line => ({context: line, screen: OLD_NODE_ON_SCREEN});
// What each agent's adapter makes of the two, which doesn't load here; `tests/test-needs.mjs` holds
// them equal.
const ANSWERS = {
  devin: asContext,
  opencode: withScreen,
  'opencode-1': withScreen,
  goose: line => ({banner: line}),
  copilot: line => ({additionalContext: line}),
  'agent-plugins': line => ({additional_context: line}),
  antigravity: line => ({injectSteps: [{systemMessage: {systemMessage: line}}]})
};
const onBoth = line =>
  Object.assign({systemMessage: `Program Clerk: ${OLD_NODE_ON_SCREEN}`}, asContext(line));

/** A start's whole answer where nothing else of the plugin loads, '' on a Node.js new enough. */
export const oldNodeAnswer = (argv = process.argv.slice(2), version = process.versions.node) => {
  const line = oldNodeLine(version);
  if (!line) return '';
  const named = argv.find(arg => arg.startsWith('--harness=')) || '';
  const answer = ANSWERS[named.slice('--harness='.length)] || onBoth;
  return JSON.stringify(answer(line));
};

export const missingGit = error => Boolean(error.cause && error.cause.code === 'ENOENT');
