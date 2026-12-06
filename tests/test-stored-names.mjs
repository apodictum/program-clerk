import test from 'tape-six';
import {storedRecord} from '../plugins/program-clerk/scripts/lib/stored-names.mjs';

test('a record in the new names comes back equal', t => {
  const now = {collectedAt: 'b', items: {1: {htmlUrl: 'u', isPr: false}}};
  t.deepEqual(storedRecord(now), now);
  t.equal(storedRecord(null), null);
});

test('the new spelling wins when a record holds both', t => {
  t.deepEqual(storedRecord({collected_at: 'a', collectedAt: 'b'}), {collectedAt: 'b'});
  t.deepEqual(storedRecord({collectedAt: 'b', collected_at: 'a'}), {collectedAt: 'b'});
});

test("an event's kind and a summary's byKind keys move; another value is data", t => {
  t.deepEqual(
    storedRecord({
      events: [
        {kind: 'advisory.cve_assigned', cve_id: 'CVE-1'},
        {kind: 'issue.new', title: 'advisory.cve_assigned'}
      ],
      summary: {by_kind: {'alerts.code_scanning': 1}}
    }),
    {
      events: [
        {kind: 'advisory.cveAssigned', cveId: 'CVE-1'},
        {kind: 'issue.new', title: 'advisory.cve_assigned'}
      ],
      summary: {byKind: {'alerts.codeScanning': 1}}
    }
  );
});

test("a release tagged __proto__ stays the record's own key", t => {
  const renamed = storedRecord(
    JSON.parse('{"releases": {"__proto__": {"tag_name": "__proto__"}}}')
  );
  t.ok(Object.hasOwn(renamed.releases, '__proto__'));
  t.equal(JSON.stringify(renamed), '{"releases":{"__proto__":{"tagName":"__proto__"}}}');
});
