// `triage.mjs show`'s text: a triage worksheet's item with every field whole, in pages past a
// budget, so an agent never judges from a cut of its own.

const evidenceText = ({source, asserted} = {}) =>
  `${source}, ${asserted ? 'asserted' : 'unasserted'}`;

const noteOf = note => note?.filePath ?? note?.recordId;

const ABOUT = {
  newTag: item => `${item.tag} · ${item.count ?? item.records?.length ?? 0} notes`,
  tagSuggestion: item => `${item.id} · ${item.tag} on ${noteOf(item.record)}`,
  edgeType: item => `${item.id} · ${noteOf(item.from)} → ${item.toPath}`,
  duplicate: item =>
    `${item.id} · ${noteOf(item.a)} ~ ${noteOf(item.b)} · distance ${item.distance}`
};

/** A worksheet's items, a line each: its `show --item` number, its subject, and its evidence. */
export const renderTriageIndex = worksheet =>
  (worksheet.items ?? [])
    .map((item, i) => `${i + 1}. ${ABOUT[worksheet.kind](item)} · ${evidenceText(item.evidence)}`)
    .join('\n');

const section = (heading, text) => `--- ${heading} ---\n${text}`;

/** One item as text, nothing cut: every field, and a note's opening as text of its own. */
export const renderTriageItem = (kind, item, n, total) => {
  const out = [
    `item ${n} of ${total}: ${kind === 'newTag' ? item.tag : item.id}`,
    `evidence: ${evidenceText(item.evidence)}`
  ];
  for (const [key, value] of Object.entries(item)) {
    if (key === 'evidence') continue;
    if (typeof value?.bodyHead === 'string') {
      const {bodyHead, ...brief} = value;
      out.push(section(key, JSON.stringify(brief, null, 2)));
      out.push(section(`${key}: the body's opening`, bodyHead));
    } else out.push(section(key, JSON.stringify(value, null, 2)));
  }
  out.push(`--- end of item ${n} ---`);
  return out.join('\n');
};
