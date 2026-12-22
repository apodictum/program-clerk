// A digest quotes strangers and a terminal obeys some control bytes, so the plain form has none.
// Claude Code draws ANSI codes in a hook's message, and no Markdown.

// Whole sequences first, so none leaves its tail as text.
const ESCAPES =
  /\x1b\[[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]|\x1b\][\x20-\x7e]*(?:[\x07\x9c]|\x1b\\)|\x1b[\x20-\x2f]*[\x30-\x7e]/g;
const CONTROLS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;

/** The text with no escape sequence and no control byte but a tab and a newline. */
export const withoutControls = text => text.replace(ESCAPES, '').replace(CONTROLS, '');

const sgr = (on, off) => text => `\x1b[${on}m${text}\x1b[${off}m`;
const bold = sgr(1, 22);
const italic = sgr(3, 23);
// Claude Code draws a hook's message in one gray, bold included, and drops dim: only a color stands
// out, so each has one meaning. Cyan: a person can open it or type it. Yellow: it waits for them, or
// is not settled.
const cyan = sgr(36, 39);
const yellow = sgr(33, 39);
const CI_COLORS = {success: sgr(32, 39), failure: sgr(31, 39)};
const heading = color => text => `\x1b[1;${color}m${text}\x1b[0m`;
const plainHeading = heading('38;5;75');
const waitingHeading = heading(33);

const OPENS = [
  /https?:\/\/[^\s)]*[^\s).,;:]/,
  /(?:projects|topics|tools|queries|raw|logs|_rules|_admin)\/[\w./@-]*[\w/]/,
  /~?(?:\/[\w.-]*\w){2,}\/?/,
  /\/(?:program-clerk:)?(?:pickup|wrap|sweep|ingest|pc(?: (?:query|check|lint|trackers|collect|import|reflect|rules|pair))?)\b/,
  /#\d+\b|GHSA(?:-\w{4}){1,3}|CVE-\d+-\d+/
];
const INLINE = new RegExp(
  [
    /`([^`\n]+)`/,
    /\*\*([^*\n]+)\*\*/,
    /\*([^*\s](?:[^*\n]*[^*\s])?)\*/,
    new RegExp(`(${OPENS.map(({source}) => source).join('|')})`),
    // a slash inside a word, as in a repository's name, opens no command and no path
    /[\w.)]\/\S*/
  ]
    .map(({source}) => source)
    .join('|'),
  'g'
);

const styledInline = text =>
  text.replace(INLINE, (all, code, strong, emphasis, opens) => {
    if (code !== undefined) return cyan(code);
    if (strong !== undefined) return bold(styledInline(strong));
    if (emphasis !== undefined) return italic(emphasis);
    return opens === undefined ? all : cyan(opens);
  });

export const BULLET = /^[-*+]\s+/;

// The labels `digest.mjs` opens a line with, and any short line that is a label alone.
const LABEL =
  /^(?:(?:Next|From) (?:from )?"[^"]*"[^:]*:|(?:Next|Active|Taken now|Plan|Backlog|New in the Backlog|Filed|Watching|The log|From the last log|Since the last look|Drift|Cut to fit)\b[^:]*:(?= |$)|[A-Z][^:]{0,60}:$)/;
const ITEM_LABEL = /^(?:Mirrors a ticket|counters):/;
const WAITS =
  /^(?:In the Inbox|A handoff waiting|Your handoff came back|Marked wrong in a draw|Past its size bound|Trackers malformed):/;
const WAITING_SECTIONS = new Set([
  'Waiting for you',
  'Terms to accept',
  'This account is to be deleted'
]);

const labeled = (line, label, paint) => {
  const [found = ''] = label.exec(line) ?? [];
  return (found ? paint(found) : '') + styledInline(line.slice(found.length));
};

const styledItem = (item, section) => {
  if (section === 'Waiting for you')
    return yellow(styledInline(item).replaceAll('\x1b[39m', '\x1b[33m'));
  return WAITS.test(item) ? labeled(item, WAITS, yellow) : labeled(item, ITEM_LABEL, bold);
};

const styledLine = (line, section, isTitle) => {
  if (BULLET.test(line)) return ` • ${styledItem(line.replace(BULLET, ''), section)}`;
  if (isTitle) return bold(line);
  if (line.startsWith('  commit: '))
    return line.replace(/^( {2}commit: )(\w+)/, (_, label, hash) => label + cyan(hash));
  return labeled(line, LABEL, bold).replace(
    /(: CI )(\w+)/,
    (_, label, result) => label + (CI_COLORS[result] ?? yellow)(result)
  );
};

export const styledOf = digest => {
  let section = '';
  let isTitled = false;
  return digest
    .split(/\r?\n/)
    .map(line => {
      if (line.startsWith('# ')) return plainHeading(line.slice(2));
      if (line.startsWith('## ')) {
        section = line.slice(3);
        return (WAITING_SECTIONS.has(section) ? waitingHeading : plainHeading)(section);
      }
      const isTitle = section === 'How we finished' && !isTitled && line !== '';
      isTitled ||= isTitle;
      return styledLine(line, section, isTitle);
    })
    .join('\n');
};
