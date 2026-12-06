// A forge's snapshot stored before the API's names moved to camelCase keeps the old names until its
// next collection writes it again, so a read renames them. The server keeps the same table for what
// it serves; this one reads the files it does not.

const OLD_FIELDS =
  'advisories_without_cve by_kind by_major by_severity by_version code_scanning collected_at comment_reactions comment_scan created_at cve_id default_branch dependents_in_order fetched_at first_run full_name gh_user has_discussions html_url is_pr last_comment merged_at open_issues open_items open_read_at owner_commented owner_reacted package_errors packages_first_run packages_only partial_errors published_at pull_request replaced_baseline review_comments tag_name top_versions updated_at used_by versions_total';

const camel = name => name.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());

const FIELDS = new Map(OLD_FIELDS.split(' ').map(name => [name, camel(name)]));

const KINDS = new Map([
  ['advisory.cve_assigned', 'advisory.cveAssigned'],
  ['alerts.code_scanning', 'alerts.codeScanning']
]);

/** `value` with every old name renamed; a record in the new names comes back equal. */
export const storedRecord = value => {
  if (Array.isArray(value)) return value.map(storedRecord);
  if (value === null || typeof value !== 'object') return value;
  const entries = [];
  for (const [key, v] of Object.entries(value)) {
    const name = FIELDS.get(key) ?? KINDS.get(key) ?? key;
    // a record holding both spellings keeps the new one
    if (name !== key && Object.hasOwn(value, name)) continue;
    entries.push([
      name,
      key === 'kind' && typeof v === 'string' ? (KINDS.get(v) ?? v) : storedRecord(v)
    ]);
  }
  // fromEntries defines a key such as a release's tag `__proto__` as its own property
  return Object.fromEntries(entries);
};
