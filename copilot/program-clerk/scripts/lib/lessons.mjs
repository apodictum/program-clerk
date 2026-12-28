// A project's lessons as retirement plans them, and as the mark of a wrap names them.

const DATE = /\b(\d{4}-\d{2}-\d{2})\b/;
const BULLET = /^[-*] (\S.*)$/;
const OPENING = 100;

const partsOf = text => {
  const doc = String(text);
  const end = /^---\r?\n/.test(doc) ? doc.search(/\r?\n---\r?\n/) : -1;
  return end < 0
    ? {head: '', body: doc}
    : {head: doc.slice(0, end), body: doc.slice(end).replace(/^\r?\n---\r?\n/, '')};
};

/** A note's title by its frontmatter; null with none, or one in a form not read here. */
export const titleIn = text => {
  const value = /^title: *(\S.*)$/m.exec(partsOf(text).head)?.[1].trimEnd();
  if (!value || /^[>|&*!]/.test(value)) return null;
  if (value.startsWith("'")) return value.slice(1, -1).replaceAll("''", "'");
  if (!value.startsWith('"')) return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
};

// A bullet's name: its words up to its first sentence's end, at most OPENING characters.
const openingOf = text => {
  const stop = text.search(/\.(\s|$)/);
  return (stop < 0 ? text : text.slice(0, stop + 1)).slice(0, OPENING).trimEnd();
};

const dayIn = text => DATE.exec(text)?.[1] ?? null;

/**
 * Outside code fences, a note's `## ` sections; in a note of one heading at most, its top-level bullets,
 * each named by `- ` and its opening; and in a piece with a `title` and no heading that opens with prose,
 * the piece itself. `also` holds what else names a lesson: a detail inside it, or the heading or the title
 * above it.
 */
export const lessonsOf = (note, text, title = null) => {
  const lead = {heading: title === null ? null : `## ${title}`, bullets: [], details: []};
  const sections = [];
  let at = lead;
  let opensWithProse = false;
  let fenced = false;
  for (const line of partsOf(text).body.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    if (fenced) continue;
    if (line.startsWith('## ')) {
      at = {heading: line.trimEnd(), bullets: [], details: []};
      sections.push(at);
      continue;
    }
    const bullet = BULLET.exec(line)?.[1];
    if (bullet !== undefined) at.bullets.push({heading: `- ${openingOf(bullet)}`, text: bullet});
    else if (/^#{3,6} /.test(line)) at.details.push(line.trimEnd());
    else if (at.bullets.length && /^\s+\S/.test(line)) at.bullets.at(-1).text += ` ${line.trim()}`;
    else if (at === lead && !lead.bullets.length && line.trim()) opensWithProse = true;
  }
  const whole = ({heading, bullets, details}) => ({
    ...{note, heading, dated: dayIn(heading)},
    also: [...bullets.map(bullet => bullet.heading), ...details]
  });
  if (sections.length > 1) return sections.map(whole);
  if (!sections.length && title !== null && opensWithProse) return [whole(lead)];
  const bullets = [lead, ...sections].flatMap(part => part.bullets);
  if (!bullets.length) return sections.map(whole);
  const also = [lead, ...sections].map(part => part.heading).filter(Boolean);
  return bullets.map(({heading, text}) => ({note, heading, dated: dayIn(text), also}));
};

const isBullet = name => name.startsWith('- ');
// An agent leaves out a bullet's bold as often as not.
const plainOf = name => name.replace(/[*_`]/g, '');

/**
 * A reader of marks over `lessons`: the ones a mark names in its own note, or, where a split or a regroup
 * moved one, the only one so named. A heading is named whole, and a bullet by as many of its opening
 * words as the wrap wrote.
 */
export const namerOf = lessons => {
  const headed = new Map();
  const bulleted = [];
  for (const lesson of lessons)
    for (const name of new Set([lesson.heading, ...(lesson.also ?? [])].map(plainOf)))
      if (isBullet(name)) bulleted.push([name, lesson]);
      else headed.set(name, [...(headed.get(name) ?? []), lesson]);
  const allNamed = words => {
    if (!isBullet(words)) return headed.get(words) ?? [];
    const found = bulleted.filter(([name]) => name.startsWith(words) || words.startsWith(name));
    return [...new Set(found.map(([, lesson]) => lesson))];
  };
  return ({note, heading}) => {
    const named = allNamed(plainOf(heading));
    const here = named.filter(lesson => lesson.note === note);
    if (here.length) return here;
    return named.length === 1 ? named : [];
  };
};
