// What a hook reads from its harness and how it answers there. A harness's own hooks file names it
// with `--harness=<name>`; none is Claude Code. Each adapter turns its harness's payload into the
// shape the hooks read (Claude Code's, with `cwd` always text, '' for none, and `edit_targets`
// added), names the tools that edit, and writes the hooks' answers in the harness's own form, so a
// port adds an adapter here and no hook changes.

const flagOf = (argv, name) => {
  const prefix = `--${name}=`;
  const arg = argv.find(a => a.startsWith(prefix));
  return arg === undefined ? undefined : arg.slice(prefix.length);
};

const CLAUDE_CODE = {
  name: 'claude-code',
  editTools: ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'],
  payload: raw => {
    const target = raw.tool_input?.file_path ?? raw.tool_input?.notebook_path;
    return {
      ...raw,
      cwd: typeof raw.cwd === 'string' ? raw.cwd : '',
      edit_targets: typeof target === 'string' && target ? [target] : []
    };
  },
  // Claude Code reads a session-start hook's plain stdout as context. `display`, when given, is what
  // the person sees beside it, `{plain, styled}`: only a terminal is known to draw ANSI codes.
  context: (event, text, display) =>
    event === 'SessionStart'
      ? text
      : JSON.stringify({
          ...(display === undefined
            ? {}
            : {
                systemMessage:
                  process.env.CLAUDE_CODE_ENTRYPOINT === 'cli' ? display.styled : display.plain
              }),
          hookSpecificOutput: {hookEventName: event, additionalContext: text}
        }),
  deny: message => ({stdout: '', stderr: message, exitCode: 2})
};

const ADAPTERS = {[CLAUDE_CODE.name]: CLAUDE_CODE};

/** The adapter the hooks file names, Claude Code's by default; null for a name no adapter has. */
export const harnessOf = (argv = process.argv.slice(2)) =>
  ADAPTERS[flagOf(argv, 'harness') ?? CLAUDE_CODE.name] ?? null;
