import test from 'tape-six';
import {lessonsOf, namerOf, titleIn} from '../plugins/program-clerk/scripts/lib/lessons.mjs';

const NOTE = 'projects/p/learnings/tools.md';
const keysOf = lessons => lessons.map(({heading, dated}) => [heading, dated]);
const named = (lessons, heading, note = NOTE) =>
  namerOf(lessons)({note, heading}).map(lesson => lesson.heading);

test('a note\'s lessons are its "## " headings outside code, each with the day it names', t => {
  const text = [
    '---',
    'title: L',
    '---',
    '## A trap with the runner (2026-08-04)',
    'text',
    '```',
    '## not a lesson',
    '```',
    '## Undated lesson  ',
    '### a subsection'
  ].join('\r\n');
  t.deepEqual(keysOf(lessonsOf('projects/p/learnings.md', text)), [
    ['## A trap with the runner (2026-08-04)', '2026-08-04'],
    ['## Undated lesson', null]
  ]);
});

test('a piece of one heading holds its lessons as top-level bullets, each keyed by its opening', t => {
  const long = 'x'.repeat(120);
  const text = [
    '## p learnings: Python front end',
    '',
    '- Three offsets meet when JavaScript reads the AST. The fixture needs an emoji.',
    '  It shows up later *(§107, 2026-08-30; half-saved)*',
    '  - a nested bullet is part of the lesson above',
    `- ${long}`,
    '* An undated lesson with no period at all'
  ].join('\n');
  const lessons = lessonsOf(NOTE, text, 'Python front end');
  t.deepEqual(keysOf(lessons), [
    ['- Three offsets meet when JavaScript reads the AST.', '2026-08-30'],
    [`- ${'x'.repeat(100)}`, null],
    ['- An undated lesson with no period at all', null]
  ]);
  t.deepEqual(named(lessons, '- Three offsets meet when'), [lessons[0].heading], 'by its opening');
  t.equal(named(lessons, '## p learnings: Python front end').length, 3, 'its heading names each');
  t.equal(named(lessons, '## Python front end').length, 3, "and so does the piece's title");
});

test('a bullet inside a section names that section, whose detail it is', t => {
  const text =
    '## First lesson\n\n- a detail of the first one, at length\n\n### A part of it\n\n## Second lesson\n';
  const lessons = lessonsOf(NOTE, text);
  t.deepEqual(keysOf(lessons), [
    ['## First lesson', null],
    ['## Second lesson', null]
  ]);
  t.deepEqual(named(lessons, '- a detail of the first one'), ['## First lesson']);
  t.deepEqual(named(lessons, '### A part of it'), ['## First lesson']);
  t.deepEqual(named(lessons, '## Second lesson'), ['## Second lesson']);
  t.deepEqual(named(lessons, '## Second'), [], 'a heading is named whole');
});

test("a piece with no heading is one lesson, its title's, unless it opens with a bullet", t => {
  const title = 'The cut is by bytes (2026-12-03)';
  const prose = 'It cost a day.\n\n- the first sign of it was a log\n- the second was a test\n';
  const lessons = lessonsOf(NOTE, prose, title);
  t.deepEqual(keysOf(lessons), [[`## ${title}`, '2026-12-03']]);
  t.deepEqual(named(lessons, `## ${title}`), [`## ${title}`]);
  t.deepEqual(named(lessons, '- the first sign of it was'), [`## ${title}`]);
  const bullets = lessonsOf(
    NOTE,
    '- one lesson about tools\n- another lesson about tools\n',
    'Tools'
  );
  t.deepEqual(keysOf(bullets), [
    ['- one lesson about tools', null],
    ['- another lesson about tools', null]
  ]);
  t.deepEqual(
    lessonsOf('projects/p/learnings.md', 'No lesson yet.\n'),
    [],
    'a whole note has none'
  );
});

test('emphasis and code marks count for nothing in a name, which an agent may leave out', t => {
  const lessons = lessonsOf(
    NOTE,
    '## The `cut` is by bytes\n\n- **A run of *two* halves** is one.\n'
  );
  t.equal(named(lessons, '- A run of two halves is').length, 1);
  t.equal(named(lessons, '- **A run of *two*').length, 1);
  t.equal(named(lessons, '## The cut is by bytes').length, 1);
  t.equal(named(lessons, '- A run of three halves is').length, 0);
});

test('a lesson that a split moved is named from its old note, while its name is in one place', t => {
  const old = 'projects/p/learnings.md';
  const tools = lessonsOf(NOTE, '## A trap\n\n## Twice\n');
  const tests = lessonsOf('projects/p/learnings/tests.md', '## Twice\n\n## Another\n');
  const all = [...tools, ...tests];
  t.deepEqual(named(all, '## A trap', old), ['## A trap']);
  t.deepEqual(named(all, '## Twice', old), [], 'two places: neither is known to be it');
  t.equal(namerOf(all)({note: NOTE, heading: '## Twice'})[0].note, NOTE, 'its own note first');
});

test("a note's title is read from its frontmatter, as YAML writes it on one line", t => {
  const of = line => titleIn(`---\n${line}\ntype: research\n---\ntitle: not this\n`);
  t.equal(of('title: What agents cost'), 'What agents cost');
  t.equal(
    of('title: "2026-12-27: what a \\"dispatch\\" used"'),
    '2026-12-27: what a "dispatch" used'
  );
  t.equal(of("title: 'It''s one'"), "It's one");
  t.equal(of('title: >-'), null, 'a folded one is not read');
  t.equal(titleIn('title: no frontmatter'), null);
});
