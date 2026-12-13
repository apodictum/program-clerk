// The plugin's agents in the form Copilot CLI takes: its own name for the effort, its own form of the
// account's tools, and no model, since a name of Claude Code's means nothing there.

const toolOf = name =>
  name.replace(/^mcp__(?:plugin_program-clerk_)?program-clerk__/, 'program-clerk/');

export const copilotAgent = text => {
  const [, head, body] = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text);
  const tools = /^tools:([\s\S]*)$/m
    .exec(head)[1]
    .split(',')
    .map(name => toolOf(name.trim()));
  const kept = head
    .replace(/^tools:[\s\S]*$/m, '')
    .replace(/^(?:model|omitClaudeMd): .*\r?\n/gm, '')
    .replace(/^effort: /m, 'reasoningEffort: ');
  const list = [...new Set(tools)].map(name => `  - ${name}\n`).join('');
  return `---\n${kept}tools:\n${list}---\n${body}`;
};

/** The name its file has there. */
export const copilotFile = name => name.replace(/\.md$/, '.agent.md');
