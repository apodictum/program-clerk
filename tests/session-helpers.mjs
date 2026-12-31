// What the tests of the agents' sessions share: a reader's turns, and a run of `/pc reflect` over them.

import {SETTINGS_PATH} from '../plugins/program-clerk/scripts/lib/settings.mjs';
import {unreadSessions} from '../plugins/program-clerk/scripts/lib/turns.mjs';

/**
 * What a run finds in a home of the test's, `found`, and each session's turns in it, `wordsOf`. `about` is
 * the reader, the session the run is in, and the time.
 */
export const readingOf = about => {
  const found = ({top, env}, more) =>
    unreadSessions({tops: [top], read: {}, env, ...about, ...more});
  const wordsOf = home =>
    found(home)
      .sessions.map(({id, turns}) => [id, ...turns.map(({before, words}) => [before, words])])
      .toSorted();
  return {found, wordsOf};
};

/** The account's answer to a read of its settings, which name these models. */
export const settingsAsk = models => async () => ({
  status: 200,
  text: JSON.stringify({items: [{path: SETTINGS_PATH, frontmatter: {models}}]})
});

/** The account as a run of `/pc reflect` in the project `shop` meets it; `filed` gets each proposal. */
export const reflectRoutes = filed => ({
  'GET /system/app': {body: {url: 'https://app.example.test/'}},
  'GET /rules/me': {status: 404, body: {details: {path: '_rules/people/p1.md'}}},
  'GET /rules/team': {status: 404, body: {details: {path: '_rules/team.md'}}},
  'GET /notes/projects/shop/feedback.md': {body: '## Name the account\n\nSay which.\n'},
  'GET /proposals': {body: {items: []}},
  'POST /proposals': ({json}) => {
    filed.push(json);
    return {status: 201, body: {id: 'p-1'}};
  },
  'GET /notes/projects/': {body: {files: ['shop/']}}
});

/**
 * Files a run of `/pc reflect` where the agent marks no paste: the list, what the person says that picks
 * nothing, and then their pick. `file` runs the command, and `answer` records their next message. Returns
 * the list.
 */
export const fileAfterAnswer = async (t, {file, answer, sent, lines, pick = 'all'}) => {
  lines.length = 0;
  await file();
  const list = lines.join('\n');
  t.equal(sent.length, 0, 'nothing goes out before the person answers');
  t.matchString(list, /Which do you keep\? Answer all, none, or the numbers, such as 1, 3\.$/);
  lines.length = 0;
  await file();
  t.equal(sent.length, 0, 'nor when the agent asks again with no word of theirs');
  t.matchString(lines.at(-1), /has no message of theirs since the list/);
  answer('wait, what is this?');
  lines.length = 0;
  await file();
  t.equal(sent.length, 0, 'nor on a message that picks nothing');
  t.ok(lines.join('\n').startsWith(list), 'the list shows again');
  t.matchString(lines.at(-1), /"wait, what is this\?", is not all, none, or numbers/);
  answer(pick);
  lines.length = 0;
  await file();
  return list;
};
