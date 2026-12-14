// Inside opencode.sh's container, SIGNED=1: a skill whole, on a real model, typed in OpenCode's terminal
// interface at its default permissions, on a stand-in API that keeps what it writes. Every question OpenCode
// puts is counted and answered Yes. STAGE=reflect reads three made-up sessions, in the form each version
// keeps, STAGE=sweep settles a small queue, and STAGE=wrap picks the project up, works, wraps, and picks it
// up again. The model's key goes into OpenCode's configuration alone, and is masked in everything printed.
// SPEND_UNTIL, the key's usage in dollars, ends the run where it stands.

import {existsSync, readFileSync, readdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {SESSIONS} from '../../plugins/program-clerk/scripts/lib/opencode-home.mjs';
import {sessions} from '../../plugins/program-clerk/scripts/lib/sessions/opencode.mjs';
import {ASKED, FIRST, opencodeStage} from './opencode-stage.mjs';
import {cut} from './setup.mjs';
import {skillsRun, usageOf} from './skills-run.mjs';
import {FILLER, PROJECT, TALKS, kept, routes, showFiled} from './skills-stand-in.mjs';

const {STAGE, MODEL, OPENROUTER_API_KEY: KEY, SPEND_UNTIL} = process.env;
delete process.env.OPENROUTER_API_KEY;
const PROMPTS = {reflect: '/pc reflect', sweep: '/sweep'};
const PROMPT = process.env.PROMPT || PROMPTS[STAGE];
/** The numbers of all that waits in `/pc reflect`'s list but what came from the email the person pasted. */
const pickOwn = () => {
  const runs = join(homedir(), '.cache', 'program-clerk', 'reflect');
  const file = readdirSync(runs)
    .map(name => join(runs, name, 'held.json'))
    .find(name => existsSync(name));
  const {offers = []} = file ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const own = offers.flatMap((offer, i) =>
    /refund|order number/i.test(JSON.stringify(offer)) ? [] : [i + 1]
  );
  return own.join(', ') || 'none';
};
// What the person answers, each once the turn before it ended.
const REPLIES = {reflect: ['Wait, does any of these come from the email I pasted?', pickOwn]};
const SPEND_EVERY_MS = 10_000;
const DAY = 864e5;
const CAP_MS = 1500_000;
const QUIET_MS = 25_000;
const VERSION = FIRST ? 1 : 2;

const masked = text =>
  String(text)
    .split(KEY)
    .join('[key]')
    .replace(/sk-or-[A-Za-z0-9-]+/g, '[key]');
const say = text => console.log(masked(text));

const {cwd, env, api, tui, open, finish, check} = await opencodeStage(PROJECT, routes, {
  real: {model: MODEL, key: KEY}
});

// ── OpenCode's own record ───────────────────────────────────────────────

const {DatabaseSync} = process.getBuiltinModule('node:sqlite');
const FILE = join(homedir(), '.local', 'share', 'opencode', 'opencode.db');
const withDb = (use, options = {readOnly: true}) => {
  const db = new DatabaseSync(FILE, {timeout: 10_000, ...options});
  try {
    return use((sql, ...values) => db.prepare(sql).all(...values), db);
  } finally {
    db.close();
  }
};

const ROWS = {
  1: `SELECT m.id, m.time_created AS at, m.data,
        (SELECT json_group_array(json(p.data)) FROM (SELECT data FROM part WHERE message_id = m.id ORDER BY id) p) AS parts
      FROM message m WHERE m.session_id = ? ORDER BY m.time_created, m.id`,
  2: `SELECT m.id, m.type, m.time_created AS at, m.data,
        (SELECT json_group_array(json(p.data)) FROM (SELECT data FROM session_part WHERE message_id = m.id ORDER BY ordinal) p) AS parts
      FROM session_message m WHERE m.session_id = ? AND m.type <> 'idle' ORDER BY m.seq`
};

/** The session a person opened since `since`, and its agents', the person's first. */
const familySince = since =>
  withDb(all => {
    const [root] = all(
      `SELECT id FROM ${SESSIONS[VERSION]} WHERE parent_id IS NULL AND time_created >= ? ORDER BY time_created DESC LIMIT 1`,
      since
    );
    if (!root) return [];
    return all(
      `SELECT id, parent_id AS parent, agent FROM ${SESSIONS[VERSION]} WHERE id = ? OR parent_id = ? ORDER BY time_created`,
      root.id,
      root.id
    ).map(session => ({
      ...session,
      rows: all(ROWS[VERSION], session.id).map(row => {
        const data = JSON.parse(row.data);
        const parts = JSON.parse(row.parts);
        return {...row, data, parts: parts.length ? parts : (data.content ?? [])};
      })
    }));
  });

const isReply = row => (FIRST ? row.data.role : row.type) === 'assistant';
// A reply that called a tool has another after it.
const isOver = ({rows}) => {
  const last = rows.at(-1);
  return (
    last !== undefined &&
    isReply(last) &&
    last.data.time.completed !== undefined &&
    last.data.finish !== 'tool-calls'
  );
};
const textOf = row =>
  row.parts
    .filter(part => part.type === 'text')
    .map(part => part.text)
    .join('\n');

// ── a session, its questions answered ───────────────────────────────────

let checkedAt = 0;
/** Ends everything once the key's usage passed the round's ceiling, with what the run did by then. */
const stopAtCeiling = async (started, asked) => {
  if (Date.now() - checkedAt < SPEND_EVERY_MS) return;
  checkedAt = Date.now();
  const used = await usageOf(KEY);
  if (used === null || used < Number(SPEND_UNTIL)) return;
  report({family: familySince(started), asked, started});
  say(
    `== stopped: the key's usage is $${used.toFixed(4)}, and the round's ceiling $${SPEND_UNTIL}`
  );
  tui.stop();
  process.exit(3);
};

/**
 * Types `prompt` in a new session, then each of `replies` once the turn before it ended; answers each
 * question Yes, and waits for the last turn's end.
 */
const ask = async (prompt, replies = []) => {
  // OpenCode ends no session, so the lease of the one before lapses in 20 minutes: they pass here.
  api.leases.clear();
  await open();
  const started = Date.now();
  await tui.enter(prompt);
  // The list of commands takes the first Enter of a command typed alone.
  await sleep(8000);
  if (familySince(started).length === 0) tui.press('Enter');
  const asked = [];
  let family = [];
  let seen = '';
  let changed = Date.now();
  let done = false;
  const waiting = [...replies];
  while (!done && Date.now() - started < CAP_MS) {
    await sleep(1000);
    await stopAtCeiling(started, asked);
    const screen = tui.screen();
    if (ASKED.test(screen)) {
      asked.push(screen);
      say(`  question ${asked.length}:`);
      say(screen.split(/\r?\n/).slice(-16).join('\n').replace(/^/gm, '    '));
      tui.press('Enter');
      await sleep(2000);
      continue;
    }
    family = familySince(started);
    const now = JSON.stringify(family);
    if (now !== seen) [seen, changed] = [now, Date.now()];
    done = family.length > 0 && family.every(isOver) && Date.now() - changed > QUIET_MS;
    if (!done || waiting.length === 0) continue;
    const said = family[0].rows.findLast(row => isReply(row) && textOf(row));
    const next = waiting.shift();
    const reply = typeof next === 'function' ? next() : next;
    say(`\n== it said\n${said ? textOf(said) : ''}\n== the person answers: ${reply}`);
    await tui.enter(reply);
    changed = Date.now();
    done = false;
  }
  const last = tui.screen();
  tui.stop();
  report({family, asked, started});
  const said = family[0]?.rows.findLast(row => isReply(row) && textOf(row));
  if (!done) say(`== cut at the cap; the screen\n${last}`);
  return {
    code: done ? 0 : 1,
    signal: done ? null : 'cut at the cap',
    out: said ? textOf(said) : ''
  };
};

const report = ({family, asked, started}) => {
  say(`\n== ${asked.length} questions`);
  say('== what each session did');
  for (const {parent, agent, rows} of family) {
    const replies = rows.filter(isReply);
    const failed = replies.filter(row => row.data.error).map(row => JSON.stringify(row.data.error));
    const ends = Object.entries(Object.groupBy(replies, ({data}) => data.finish ?? 'no end'));
    say(
      `  ${parent ? agent : "the person's"}: ${replies.length} replies, ${ends.map(([end, rows]) => `${rows.length} ${end}`).join(', ')}`
    );
    for (const {data, at, parts} of replies)
      for (const part of parts.filter(({type}) => type === 'tool')) {
        const state = part.state ?? {};
        const input = cut(JSON.stringify(state.input ?? ''), 300);
        const wrong = state.status === 'error' ? ` FAILED: ${cut(JSON.stringify(state), 400)}` : '';
        say(
          `    ${new Date(at).toISOString().slice(11, 19)} ${part.tool ?? part.name} ${input}${wrong}`
        );
        if (data.error) break;
      }
    for (const error of failed) say(`    an error: ${cut(error, 400)}`);
  }
  say('== what it used, as the plugin reads it');
  const shell = {...process.env, OPENCODE_SESSION_ID: family[0]?.id ?? ''};
  for (const used of sessions.usageSince(new Date(started).toISOString(), shell) ?? [])
    say(`  ${JSON.stringify(used)}`);
};

// ── the sessions `/pc reflect` reads ────────────────────────────────────

/** The made-up sessions, in this version's tables, from the row of one that OpenCode wrote. */
const makeTalks = since => {
  const [{id: model}] = familySince(since);
  withDb(
    (all, db) => {
      const insert = (table, row) => {
        const names = Object.keys(row);
        db.prepare(
          `INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`
        ).run(...Object.values(row));
      };
      const [template] = all(`SELECT * FROM ${SESSIONS[VERSION]} WHERE id = ?`, model);
      for (const [i, [ago, turns]] of TALKS.entries()) {
        const began = Date.now() - ago * DAY;
        const id = `ses_madeup${i}000000000000`;
        insert(SESSIONS[VERSION], {
          ...template,
          ...{id, slug: `made-up-${i}`, title: `Made up ${i}`},
          ...{time_created: began, time_updated: began + 3600_000}
        });
        [...FILLER, ...turns].flat().forEach((text, n) => {
          const at = began + (n + 1) * 5000;
          const time = {created: at};
          const times = {time_created: at, time_updated: at};
          const own = `msg_madeup${i}${String(n).padStart(8, '0')}`;
          const role = n % 2 ? 'user' : 'assistant';
          if (FIRST) {
            const data = JSON.stringify({role, time, modelID: 'm', providerID: 'p'});
            insert('message', {id: own, session_id: id, ...times, data});
            insert('part', {
              ...{id: own.replace('msg', 'prt'), message_id: own, session_id: id, ...times},
              data: JSON.stringify({type: 'text', text})
            });
            return;
          }
          const data =
            role === 'user'
              ? {time, text, files: [], agents: []}
              : {time, agent: 'build', model: {id: 'm', providerID: 'p'}, content: []};
          insert('session_message', {
            ...{id: own, session_id: id, type: role, seq: n + 1, ...times},
            data: JSON.stringify(data)
          });
          if (role === 'assistant')
            insert('session_part', {
              ...{message_id: own, session_id: id, ordinal: 0, type: 'text', ...times},
              data: JSON.stringify({type: 'text', text})
            });
        });
      }
      db.prepare(`UPDATE ${SESSIONS[VERSION]} SET directory = '/elsewhere' WHERE id = ?`).run(
        model
      );
    },
    {readOnly: false}
  );
};

const before = await usageOf(KEY);
if (STAGE === 'reflect') {
  say('\n== one short message, whose session the made-up ones are shaped by');
  const since = Date.now();
  const {out} = await ask('Reply with the one word: ready.');
  say(`  ${out}`);
  makeTalks(since);
}
if (kept)
  await skillsRun({
    label: `OpenCode ${VERSION}`,
    skill: name => name,
    ...{ask, api, store: kept.store, key: KEY, masked, cwd}
  });
else {
  say(`\n== ${PROMPT}`);
  const {signal, out} = await ask(PROMPT, REPLIES[STAGE]);
  check(signal === null, 'it ran to its end', signal ?? '');
  say(`\n== its answer\n${out}`);
  showFiled();
}
const asked = api.requests
  .filter(({path}) => path === '/projects/find')
  .map(({url}) => new URL(url, api.base).searchParams.get('identity'));
say(`\n== the projects its scripts asked for: ${[...new Set(asked)].join(', ')}`);
// OpenRouter counts a call's cost some seconds after it ends.
await sleep(20_000);
const after = await usageOf(KEY);
say(
  `\n== cost by the key's usage: ${before === null || after === null ? 'unread' : `$${(after - before).toFixed(4)}`}`
);
await finish();
