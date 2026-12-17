// A digest quotes strangers and a terminal obeys some control bytes, so the plain form has none.
// Claude Code draws ANSI codes in a hook's message, and no Markdown.

// Whole sequences first, so none leaves its tail as text.
const ESCAPES =
  /\x1b\[[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]|\x1b\][\x20-\x7e]*(?:[\x07\x9c]|\x1b\\)|\x1b[\x20-\x2f]*[\x30-\x7e]/g;
const CONTROLS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;

/** The text with no escape sequence and no control byte but a tab and a newline. */
export const withoutControls = text => text.replace(ESCAPES, '').replace(CONTROLS, '');

const INLINE = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\*([^*\s](?:[^*\n]*[^*\s])?)\*/g;

const styledInline = text =>
  text.replace(INLINE, (_, code, bold, italic) => {
    if (code !== undefined) return `\x1b[36m${code}\x1b[39m`;
    if (bold !== undefined) return `\x1b[1m${styledInline(bold)}\x1b[22m`;
    return `\x1b[3m${italic}\x1b[23m`;
  });

const LABEL = /^[A-Z][^:]*:$/;

export const BULLET = /^[-*+]\s+/;

const styledLine = line => {
  if (line.startsWith('# ')) return `\x1b[1;38;5;75m${line.slice(2)}\x1b[0m`;
  if (line.startsWith('## ')) return `\x1b[1;38;5;252m${line.slice(3)}\x1b[0m`;
  if (BULLET.test(line)) return ` • ${styledInline(line.replace(BULLET, ''))}`;
  if (LABEL.test(line)) return `\x1b[3m${line}\x1b[23m`;
  return styledInline(line);
};

export const styledOf = digest => digest.split(/\r?\n/).map(styledLine).join('\n');
