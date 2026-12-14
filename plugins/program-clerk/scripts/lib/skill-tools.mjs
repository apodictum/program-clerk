// Asked for beside the server's `core`. `tests/test-skill-tools.mjs` holds the first list to the text
// of the skills but /sweep's, and the second to its agents'.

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

/** `sweeps`: /sweep runs there, its agents on the tools this address gives. */
export const toolsetAddress = (url, {sweeps = false} = {}) => {
  const tools = sweeps ? [...SKILL_TOOLS, ...SWEEP_TOOLS] : SKILL_TOOLS;
  return `${url}${url.includes('?') ? '&' : '?'}toolsets=core&tools=${tools.join(',')}`;
};

// For a client that sends every tool to the model with each request (OpenCode 1 and Goose); one
// that searches its tools searches the whole texts.
export const wholeListAddress = (url, asked) => `${toolsetAddress(url, asked)}&texts=short`;
