// The plugin's agents and skills in the form the Devin CLI takes: its own names for the tools, and no model,
// since a name of Claude Code's means nothing there.

const TOOLS = {Bash: 'exec', Read: 'read', Write: 'write'};
const HEAD = /^---\r?\n[\s\S]*?\r?\n---\r?\n/;

export const devinAgent = source => {
  const text = source.replaceAll('\r\n', '\n');
  const [, head, body] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  const tools = /^tools:([\s\S]*)$/m
    .exec(head)[1]
    .split(',')
    .map(name => TOOLS[name.trim()]);
  const kept = head
    .replace(/^tools:[\s\S]*$/m, '')
    .replace(/^(?:model|effort|omitClaudeMd): .*\n/gm, '');
  // Under a list of its tools, an agent there gets none of an MCP server's, by any name.
  const list = tools.every(Boolean)
    ? `allowed-tools:\n${tools.map(name => `  - ${name}\n`).join('')}`
    : '';
  return `---\n${kept}${list}---\n${body}`;
};

/** A skill's text without the fields that give it an agent of its own, which can start no other there. */
export const devinSkill = text =>
  text.replace(HEAD, head => head.replace(/^(?:context|agent): .*\r?\n/gm, ''));
