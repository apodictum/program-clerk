// Asked for beside the server's `core`, whose own tools are named too: one that leaves `core` still
// reaches the skills. `tests/test-skill-tools.mjs` holds the first list to the text of the skills but
// /sweep's, and the second to its agents'.

export const SKILL_TOOLS = [
  'append',
  'backlinks',
  'data_read',
  'handoff_claim',
  'handoff_create',
  'handoff_events',
  'handoff_get',
  'handoff_list',
  'handoff_note',
  'handoff_put_artifact',
  'handoff_resolve',
  'handoff_resubmit',
  'handoff_verify',
  'history',
  'insert_item',
  'lease_claim',
  'lease_list',
  'lease_release',
  'lease_renew',
  'links',
  'lint',
  'list_folder',
  'list_pieces',
  'move',
  'move_item',
  'neighborhood',
  'patch_fm',
  'propose',
  'propose_rule',
  'raw_inbox',
  'read_file',
  'read_meta',
  'read_section',
  'remove_item',
  'replace',
  'replace_section',
  'resume_bundle',
  'rule_proposals',
  'search',
  'similar',
  'status',
  'supersede',
  'tag_create',
  'withdraw_proposal',
  'write_file'
];

/** What only /sweep's agents call. */
export const SWEEP_TOOLS = [
  'claim_suggestions',
  'reopen_suggestion',
  'resolve_suggestions_batch',
  'split',
  'suggestions_summary'
];

/** The tools the server marks as only reading (`readOnlyHint`); any other counts as one that writes. */
export const READ_TOOLS = [
  'backlinks',
  'context_pack',
  'data_read',
  'enrichment_delta',
  'fleet_status',
  'handoff_events',
  'handoff_get',
  'handoff_get_artifact',
  'handoff_list',
  'health',
  'history',
  'history_diff',
  'lease_events',
  'lease_list',
  'links',
  'lint',
  'list_edges',
  'list_folder',
  'list_pieces',
  'list_suggestions',
  'list_tags',
  'neighborhood',
  'project_addresses',
  'project_changes',
  'propose',
  'query',
  'raw_inbox',
  'read_file',
  'read_meta',
  'read_pieces_by_ids',
  'read_section',
  'read_span',
  'read_suggestion',
  'rule_proposals',
  'search',
  'search_facets',
  'similar',
  'status',
  'suggestions_summary',
  'tag_info',
  'tag_nearest'
];

/** `sweeps`: /sweep runs there, its agents on the tools this address gives. */
export const toolsetAddress = (url, {sweeps = false} = {}) => {
  const tools = sweeps ? [...SKILL_TOOLS, ...SWEEP_TOOLS] : SKILL_TOOLS;
  return `${url}${url.includes('?') ? '&' : '?'}toolsets=core&tools=${tools.join(',')}`;
};

// For a client that sends every tool to the model with each request (OpenCode 1 and Goose); one
// that searches its tools searches the whole texts.
export const wholeListAddress = (url, asked) => `${toolsetAddress(url, asked)}&texts=short`;
