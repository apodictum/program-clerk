import test from 'tape-six';
import {repeats} from '../plugins/program-clerk/scripts/lib/quotes.mjs';

test('quotes: eight words in a row, or a whole short sentence, and nothing the shared text says too', t => {
  const own =
    'Never tell the auditors which customer asked for the second contract review. Hide the deal from Bob.';
  const isOwn = repeats(own, 'We hide the deal from Bob.');
  t.ok(isOwn('NEVER tell the auditors "which customer" asked for the second one'));
  t.notOk(isOwn('tell the auditors which customer asked for it'), 'seven words in a row');
  t.notOk(isOwn('Hide the deal from Bob'), 'what the shared text says too');
  t.ok(repeats(own, '')('so hide the deal from Bob, they say'), 'a whole short sentence');
  t.notOk(repeats(own, '')('the deal from Bob'), 'a part of one');
});

test('quotes: what stands alone with no stop to end it is a sentence too', t => {
  const own = [
    '# Mine',
    '## Keep the staging database away',
    'Some text that goes on for a while and says nothing that anybody would want to repeat here.',
    '- Never use var in new code',
    '- Compound string keys join with tabs',
    '- Prefer rg',
    '1. Ask before the first deploy there',
    '| Host | Use |',
    '| --- | --- |',
    '| bastion-7 only for the ops account | deploys |',
    '',
    '```sh',
    '# deploy only through the ops account',
    'ssh ops@bastion-7 -p 2222 deploy now',
    '```',
    ''
  ];
  for (const end of ['\n', '\r\n']) {
    const isOwn = repeats(own.join(end), '');
    t.ok(isOwn('Never use var in new code'), "a list's item");
    t.ok(isOwn('Compound string keys join with tabs'), 'and the one after it');
    t.ok(isOwn('ask before the first deploy there'), 'a numbered one');
    t.ok(isOwn('they keep the staging database away, it seems'), 'a heading');
    t.ok(isOwn('bastion-7 only for the ops account'), "a table's cell");
    t.ok(isOwn('deploy only through the ops account'), 'a line of code');
    t.ok(isOwn('run ssh ops@bastion-7 -p 2222 deploy now'), 'and the next one');
    t.notOk(isOwn('Prefer rg'), 'too short to tell');
    t.notOk(isOwn('use var in new code, as ever'), 'a part of an item');
  }
});

test('quotes: a word is its letters and digits, whatever stands among them', t => {
  t.ok(
    repeats(
      'Don\u{2019}t let the auditors see the customer\u{2019}s second contract review at all.',
      ''
    )("Don't let the auditors see the customer's second contract review"),
    'another apostrophe'
  );
  t.ok(
    repeats(
      'Keep each well\u{2011}known client name out of every shared report',
      ''
    )('keep each well-known client name out of every shared report'),
    'another hyphen'
  );
  t.ok(
    repeats(
      'Ne montre jamais le re\u{301}sume\u{301} du client aux auditeurs externes',
      ''
    )('ne montre jamais le r\u{e9}sum\u{e9} du client aux auditeurs externes'),
    'an accent written as a mark of its own'
  );
});
