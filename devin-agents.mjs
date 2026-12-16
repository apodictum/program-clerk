// The plugin's agents in the form the Devin CLI takes: its own names for the tools, and no model, since a
// name of Claude Code's means nothing there.

const TOOLS = {Read: 'read', Write: 'write'};

export const devinAgent = source => {
  const text = source.replaceAll('\r\n', '\n');
  const [, head, body] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  const tools = /^tools:([\s\S]*)$/m.exec(head)[1].split(',');
  const kept = head
    .replace(/^tools:[\s\S]*$/m, '')
    .replace(/^(?:model|effort|omitClaudeMd): .*\n/gm, '');
  const list = tools.map(name => `  - ${TOOLS[name.trim()]}`).join('\n');
  return `---\n${kept}allowed-tools:\n${list}\n---\n${body}`;
};
