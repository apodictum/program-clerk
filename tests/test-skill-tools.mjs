import {readFileSync, readdirSync} from 'node:fs';
import test from 'tape-six';
import {
  READ_TOOLS,
  SKILL_TOOLS,
  SWEEP_TOOLS,
  toolsetAddress,
  wholeListAddress
} from '../plugins/program-clerk/scripts/lib/skill-tools.mjs';

// The account's tools as a Claude Code session listed them: one the server adds later joins only
// once a skill names it.
const SERVER_TOOLS = new Set([
  'accept_suggestion',
  'append',
  'backlinks',
  'claim_suggestions',
  'cleanup_lint',
  'context_pack',
  'create_suggestion',
  'data_read',
  'data_write',
  'delete_file',
  'embed_pending',
  'enrichment_delta',
  'fleet_status',
  'gc_tags',
  'handoff_claim',
  'handoff_create',
  'handoff_events',
  'handoff_get',
  'handoff_get_artifact',
  'handoff_list',
  'handoff_note',
  'handoff_put_artifact',
  'handoff_resolve',
  'handoff_resubmit',
  'handoff_verify',
  'health',
  'history',
  'history_diff',
  'insert_item',
  'join',
  'lease_claim',
  'lease_events',
  'lease_list',
  'lease_release',
  'lease_renew',
  'lease_transfer',
  'links',
  'lint',
  'list_edges',
  'list_folder',
  'list_pieces',
  'list_suggestions',
  'list_tags',
  'move',
  'move_item',
  'neighborhood',
  'patch_fm',
  'project_addresses',
  'project_changes',
  'propose',
  'propose_rule',
  'query',
  'raw_inbox',
  'read_file',
  'read_meta',
  'read_piece',
  'read_pieces_by_ids',
  'read_section',
  'read_span',
  'read_suggestion',
  'record_project',
  'records_by_tag',
  'reject_suggestion',
  'remove_item',
  'reopen_suggestion',
  'replace',
  'replace_section',
  'resolve_suggestions_batch',
  'restore',
  'resume_bundle',
  'rule_proposals',
  'run_scans',
  'search',
  'search_facets',
  'similar',
  'split',
  'status',
  'suggestions_summary',
  'supersede',
  'tag_add',
  'tag_alias',
  'tag_create',
  'tag_delete',
  'tag_info',
  'tag_nearest',
  'tag_remove',
  'tag_update',
  'update_piece',
  'withdraw_proposal',
  'write_file'
]);

test("the tools taken for reading are the server's, and none of them writes", t => {
  t.deepEqual(
    READ_TOOLS.filter(name => !SERVER_TOOLS.has(name)),
    []
  );
  const writes =
    /^(?:accept|append|claim|create|data_write|delete|handoff_(?:claim|create|note|put|res|verify)|insert|lease_(?:claim|re|tr)|move|patch|propose_|record_|reject|remove|replace|reopen|resolve|restore|split|supersede|tag_(?!info|nearest)|update|withdraw|write)/;
  t.deepEqual(
    READ_TOOLS.filter(name => writes.test(name)),
    []
  );
});

// The server removes these once a release of the plugin names none of them.
const RETIRING = ['accept_suggestion', 'read_piece', 'records_by_tag', 'reject_suggestion'];

test('the plugin names no tool the server retires', t => {
  const plugin = new URL('../plugins/program-clerk/', import.meta.url);
  const named = [];
  for (const name of readdirSync(plugin, {recursive: true}).map(n => n.replaceAll('\\', '/'))) {
    if (!/\.(?:json|md|mjs)$/.test(name)) continue;
    const text = readFileSync(new URL(name, plugin), 'utf8');
    for (const tool of RETIRING)
      if (new RegExp(`\\b${tool}\\b`).test(text)) named.push(`${name}: ${tool}`);
  }
  t.deepEqual(named, []);
});

// A tool's name in code font that means something else in its file, by the file and the word.
const NOT_TOOLS = new Set(
  [
    ['notes/references/format.md', 'query'],
    ['sweep/references/duplicates.md', 'query']
  ].map(pair => pair.join('\t'))
);
// A tool a skill names only to forbid it, by the file and the word.
const FORBIDDEN = new Set([['sweep/SKILL.md', 'join'].join('\t')]);

test("the plugin's list is every tool the skills outside /sweep name in code font", t => {
  t.equal(SERVER_TOOLS.size, 90);
  const skills = new URL('../plugins/program-clerk/skills/', import.meta.url);
  const named = new Set();
  for (const name of readdirSync(skills, {recursive: true}).map(n => n.replaceAll('\\', '/'))) {
    if (!name.endsWith('.md') || name.startsWith('sweep/')) continue;
    for (const [, word] of readFileSync(new URL(name, skills), 'utf8').matchAll(/`([a-z_]+)`/g)) {
      if (SERVER_TOOLS.has(word) && !NOT_TOOLS.has([name, word].join('\t'))) named.add(word);
    }
  }
  t.deepEqual(SKILL_TOOLS, [...named].sort());
});

test("the sweep's own list is every tool its agents hold and no other skill names", t => {
  const agents = new URL('../plugins/program-clerk/agents/', import.meta.url);
  const held = new Set();
  for (const name of readdirSync(agents))
    for (const [, tool] of readFileSync(new URL(name, agents), 'utf8').matchAll(
      /\bmcp__program-clerk__([a-z_]+)/g
    ))
      held.add(tool);
  t.ok(held.size > 0);
  t.deepEqual(SWEEP_TOOLS, [...held].filter(tool => !SKILL_TOOLS.includes(tool)).sort());
});

// The server's `core` toolset, which every address asks for.
const CORE = new Set([
  'append',
  'context_pack',
  'data_read',
  'handoff_claim',
  'handoff_create',
  'handoff_get',
  'handoff_list',
  'handoff_put_artifact',
  'handoff_resolve',
  'handoff_verify',
  'history',
  'insert_item',
  'lease_claim',
  'lease_list',
  'lease_release',
  'list_folder',
  'list_pieces',
  'move_item',
  'patch_fm',
  'propose_rule',
  'query',
  'read_file',
  'read_section',
  'read_span',
  'remove_item',
  'replace',
  'replace_section',
  'resume_bundle',
  'search',
  'status',
  'update_piece',
  'write_file'
]);

test("the sweep's steps name only the tools the address gives where an agent sweeps", t => {
  const skills = new URL('../plugins/program-clerk/skills/', import.meta.url);
  const given = new Set([...CORE, ...SKILL_TOOLS, ...SWEEP_TOOLS]);
  const missing = new Set();
  for (const name of readdirSync(skills, {recursive: true}).map(n => n.replaceAll('\\', '/'))) {
    if (!name.startsWith('sweep/') || !name.endsWith('.md')) continue;
    for (const [, word] of readFileSync(new URL(name, skills), 'utf8').matchAll(/`([a-z_]+)`/g)) {
      const key = [name, word].join('\t');
      if (SERVER_TOOLS.has(word) && !given.has(word) && !NOT_TOOLS.has(key) && !FORBIDDEN.has(key))
        missing.add(`${name}: ${word}`);
    }
  }
  t.deepEqual([...missing], []);
});

test("the address asks the server for core and the skills' tools, each by a line for Goose, with the sweep's", t => {
  const fetched = toolsetAddress('https://api.programclerk.dev/mcp');
  t.equal(fetched, `https://api.programclerk.dev/mcp?toolsets=core&tools=${SKILL_TOOLS.join(',')}`);
  t.equal(wholeListAddress('https://api.programclerk.dev/mcp'), `${fetched}&texts=short`);
  const address = wholeListAddress('https://api.programclerk.dev/mcp', {sweeps: true});
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  t.ok(
    readme.split(/\r?\n/).includes(`   ${address}`),
    "Goose's remote extension, on a line of its own"
  );
});
