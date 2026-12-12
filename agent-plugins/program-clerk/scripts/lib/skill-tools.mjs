// Asked for beside the server's `core`. /sweep runs in Claude Code alone, so its tools are left
// out; `tests/test-skill-tools.mjs` holds the list to the skills' text.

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

export const toolsetAddress = url =>
  `${url}${url.includes('?') ? '&' : '?'}toolsets=core&tools=${SKILL_TOOLS.join(',')}`;

// For a client that sends every tool to the model with each request (OpenCode 1 and Goose); one
// that searches its tools searches the whole texts.
export const wholeListAddress = url => `${toolsetAddress(url)}&texts=short`;
