// What a person typed in a checkout's past sessions.

import {topOf} from './checkout.mjs';
import {sessionOf} from './common.mjs';

// A transcript written to this lately is a session still open: its end is not there yet.
const OPEN_MS = 120_000;
// Some harnesses keep a session for ever.
export const PAST_MS = 30 * 864e5;
const WORDS_MAX = 1200;
const BEFORE_MAX = 700;
const AFTER_MAX = 400;

const oneLine = text => text.replace(/\s+/g, ' ').trim();
// A request often follows what was pasted before it, so a long message keeps its end too.
const endsOf = (text, max) =>
  text.length > max ? `${text.slice(0, max / 2)} … ${text.slice(-max / 2)}` : text;
const headOf = (text, max) => (text.length > max ? `${text.slice(0, max)} …` : text);
const tailOf = (text, max) => (text.length > max ? `… ${text.slice(-max)}` : text);

/** The turns typed after `since`, each with the end of the reply before and the start of the next. */
export const turnsOf = (lines, since = '') => {
  const turns = [];
  let before = '';
  let open = null;
  for (const {at, said = '', replied} of lines) {
    if (replied !== undefined) {
      const reply = oneLine(replied);
      if (!reply) continue;
      if (open) open.after = headOf(reply, AFTER_MAX);
      open = null;
      before = reply;
      continue;
    }
    if (typeof at !== 'string' || at <= since) continue;
    const words = oneLine(said);
    if (!words) continue;
    open = {at, words: endsOf(words, WORDS_MAX), before: tailOf(before, BEFORE_MAX), after: ''};
    turns.push(open);
  }
  return turns;
};

/**
 * The person's latest message in the session `current` after `since`, by the harness's own record of it,
 * '' for none.
 */
export const lastTypedSince = (since, {reader, tops, current, env}) => {
  const session = reader.sessionsFor(tops, env).find(({id}) => id === current);
  const lines = session ? reader.read(session, tops, env) : null;
  const last = (lines ?? []).findLast(({said, unsure}) => !unsure && said?.trim());
  return last && Date.parse(last.at) > Date.parse(since) ? last.said.trim() : '';
};

const PICK = /^(?:all|none|\d+(?:(?:\s*,\s*and\s+|\s*[,&]\s*|\s+and\s+|\s+)\d+)*)[.!]?$/i;

/**
 * What the person's message picks of the list, null when it is anything but a pick: in "1 and 3, not 2",
 * a number can mean either.
 */
export const pickedIn = (said, offers) => {
  if (!PICK.test(said)) return null;
  if (/^all/i.test(said)) return offers;
  if (/^none/i.test(said)) return [];
  const picked = said.match(/\d+/g).map(Number);
  if (picked.some(n => n < 1 || n > offers.length)) return null;
  return offers.filter((_, i) => picked.includes(i + 1));
};

/** The session a command runs in, for `lastTypedSince`. */
export const sessionHere = (reader, cwd, env) => ({
  reader,
  tops: [topOf(cwd), cwd],
  current: sessionOf(env),
  env
});

/**
 * The sessions of the checkout at `tops`, its path in each form known, that hold turns `read` has not
 * passed: `read` maps a session to the time it was read up to, and `reader` is the harness's entry in
 * `sessions/`. `kept` names every transcript there, and `open` counts the sessions left for a later
 * run.
 */
export const unreadSessions = ({reader, tops, read, current, env, now = Date.now()}) => {
  const sessions = [];
  const kept = [];
  const seen = new Set();
  const isUnread = ({id, changed}) =>
    now - changed <= PAST_MS && new Date(changed).toISOString() > (read[id] ?? '');
  let open = 0;
  for (const session of reader.sessionsFor(tops, env)) {
    const {id, changed} = session;
    kept.push(id);
    if (id === current || !isUnread(session)) continue;
    const lines = reader.read(session, tops, env);
    if (lines === null) continue;
    if (now - changed < OPEN_MS) {
      ++open;
      continue;
    }
    // A resumed session copies the turns before it into a file of its own.
    const turns = turnsOf(lines, read[id]).filter(({at, words}) => {
      const key = at + '\t' + words;
      return !seen.has(key) && seen.add(key);
    });
    if (turns.length) sessions.push({id, turns, changed: new Date(changed).toISOString()});
  }
  const compressed = (reader.compressed?.(env) ?? []).filter(({id}) => !kept.includes(id));
  kept.push(...compressed.map(({id}) => id));
  return {sessions, kept, open, compressed: compressed.filter(isUnread).length};
};
