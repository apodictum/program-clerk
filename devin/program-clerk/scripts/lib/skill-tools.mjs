// The account's MCP tools the plugin's skills outside /sweep name. A client asks for these beside the
// server's `core`, since /sweep runs in Claude Code alone; `tests/test-skill-tools.mjs` holds the
// list to the skills' text.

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

/** The MCP address `url` asking the server for its `core` toolset and the skills' tools. */
export const toolsetAddress = url =>
  `${url}${url.includes('?') ? '&' : '?'}toolsets=core&tools=${SKILL_TOOLS.join(',')}`;

/**
 * The same address with each tool described in a line, for a client that sends every tool to the
 * model with each request (OpenCode 1 and Goose). One that searches its tools searches the whole texts.
 */
export const wholeListAddress = url => `${toolsetAddress(url)}&texts=short`;
