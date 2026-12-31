// Every count is a fresh read, never a remembered one. Stages run in data-flow order, since an
// earlier one fills a later one's queue:
//   0 the one-shots
//   1 enrichBackfill, enrichStale, enrichOversized
//   2 newTag, alone, since it mints the tags the next stage judges against
//   3 tagSuggestion, edgeType
//   4 duplicate
//   5 compactionCandidate
//   6 report, last, so a backlog report is judged against the queue the sweep left
// A note that goes stale mid-sweep waits for the next sweep. A note an agent left unjudged goes to no
// later pass, and a kind whose whole pending set the last pass released back is floored at once; both
// are listed as skipped.

import {randomBytes} from 'node:crypto';
import {mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {modelFor} from './agents-model.mjs';
import {allowanceOf} from './allowance.mjs';
import {asksHelp, commandOf} from './args.mjs';
import {fileSafe, holderOf, readText, sessionOf} from './common.mjs';
import {isKeptFolder} from './compact.mjs';
import {piecesSince} from './folder-pieces.mjs';
import {identityOf, topOf} from './checkout.mjs';
import {callerOf} from './harness.mjs';
import {jsonOf, keyedConnection, request} from './http.mjs';
import {pool} from './pool.mjs';
import {findProject, isUndecided} from './project.mjs';
import {readerOf} from './sessions/index.mjs';
import {agentFolder, dropAgentFolder, isFromAgentFolder} from './sandbox.mjs';
import {readySweepDir, reportPathFor, sweepDir} from './sweep-files.mjs';
import {startOf} from './sweep-prompts.mjs';

export const STAGES = [
  ['enrichBackfill', 'enrichStale', 'enrichOversized'],
  ['newTag'],
  ['tagSuggestion', 'edgeType'],
  ['duplicate'],
  ['compactionCandidate'],
  ['report']
];
export const ALL_KINDS = STAGES.flat();
const ALIASES = {
  coverage: 'enrichBackfill',
  enrichment: 'enrichBackfill',
  agentEnrichmentStale: 'enrichStale',
  oversizedSummaries: 'enrichOversized',
  inefficiencyDetected: 'report',
  infrastructureUpgrade: 'report'
};
// The reference file under the skill each kind's agents follow.
export const PASS_FOR = {
  enrichBackfill: 'enrich',
  enrichStale: 'enrich',
  enrichOversized: 'enrich',
  newTag: 'tags',
  tagSuggestion: 'tags',
  edgeType: 'edges',
  duplicate: 'duplicates',
  compactionCandidate: 'compact',
  report: 'reports'
};
// The passes a harness runs, whose report file names each decision; the reports pass runs none.
const HARNESSED = new Set(['enrich', 'tags', 'edges', 'duplicates']);

const PER_AGENT = {enrichStale: 4, enrichOversized: 1};
// A folder's summary says what its note holds and its span, which a few new pieces rarely change.
const FOLDER_WAIT_MS = 7 * 86400000;
const FOLDER_SHARE = 0.25;
// One sweep at a time in an account: a lease on one name, renewed at each step and lapsing an hour
// after the last, so a sweep whose session closed holds the next one off for that long at most.
const SWEEP_LEASE = 'sweep:account';
const SWEEP_LEASE_S = 3600;
const MAX_STALE_AGENTS = 6;
// Seconds, measured on sweep agents: to an agent's first action, a stale note, a triage item.
const AGENT_START_S = 45;
const PER_ITEM_S = {enrichStale: 52, enrichOversized: 52, triage: 5};

export const USAGE = `usage:
  sweep.mjs begin [--state=FILE] [--include=PASS,PASS] [--exclude=PASS,PASS] [--max-passes=N] [--max-rounds=N] [--model=NAME] [--dry-run]
  sweep.mjs next [--state=FILE] [--answered]
passes: ${[...new Set(Object.values(PASS_FOR))].join(' | ')}
or a pass's kind alone: ${ALL_KINDS.join(' | ')}
--exclude takes retire too, the pass that runs after the driver's`;

const COMMANDS = {
  begin: {
    values: ['state', 'include', 'exclude', 'max-passes', 'max-rounds', 'model'],
    flags: ['dry-run']
  },
  next: {values: ['state'], flags: ['answered']}
};

const namesOf = (list = '') =>
  list
    .split(',')
    .map(name => name.trim())
    .filter(Boolean);

const kindsOf = names => {
  const kinds = names.flatMap(name => {
    const passes = ALL_KINDS.filter(kind => PASS_FOR[kind] === name);
    if (passes.length > 0) return passes;
    const kind = ALIASES[name] ?? name;
    if (!ALL_KINDS.includes(kind)) throw new TypeError(`unknown pass: ${name}\n${USAGE}`);
    return [kind];
  });
  return [...new Set(kinds)];
};

const timesOf = (option, text = '5') => {
  const n = Number(text);
  if (!Number.isInteger(n) || n < 1) throw new TypeError(`${option} takes a whole number`);
  return n;
};

export const optionsOf = argv => {
  const {command, opts} = commandOf(argv, COMMANDS, USAGE);
  return {
    command,
    opts: {
      state: opts.state ?? null,
      include: opts.include ? kindsOf(namesOf(opts.include)) : null,
      // The retirement pass has no kind here: the sweep's lead runs it after, or leaves it out.
      exclude: kindsOf(namesOf(opts.exclude).filter(name => name !== 'retire')),
      maxPasses: timesOf('--max-passes', opts.maxPasses),
      maxRounds: timesOf('--max-rounds', opts.maxRounds),
      model: opts.model,
      dryRun: opts.dryRun ?? false,
      answered: opts.answered ?? false
    }
  };
};

export const run = async (
  argv,
  {
    env = process.env,
    cwd = process.cwd(),
    out = text => console.log(text),
    now = () => new Date()
  } = {}
) => {
  if (asksHelp(argv)) {
    out(USAGE);
    return;
  }
  const {command, opts} = optionsOf(argv);
  const conn = keyedConnection(env);

  // A route the server may predate answers 404, which skips that one-shot instead of the sweep.
  const api = async (method, path, {optional = false, body} = {}) => {
    const answer = await request(conn, path, {method, body, env});
    if (answer === null) throw new Error(`no answer on ${method} ${path}`);
    if (optional && answer.status === 404) return {skipped: 'routeAbsent', route: path};
    if (answer.status >= 300) {
      throw new Error(`${answer.status} on ${method} ${path}: ${answer.text.slice(0, 300)}`);
    }
    return jsonOf(answer.text);
  };

  const holder = holderOf(sessionOf(env) || 'manual');
  const {readsRules, fileTool} = callerOf([], env);

  /** The account's sweep lease, taken or renewed with `token`; its token, or an Error saying whose. */
  const takeLease = async token => {
    const answer = await request(conn, '/leases/claim', {
      method: 'POST',
      body: {resource: SWEEP_LEASE, holder, ttlSeconds: SWEEP_LEASE_S, claimToken: token},
      env
    });
    if (answer === null) throw new Error('no answer on POST /leases/claim');
    const body = jsonOf(answer.text);
    if (answer.status < 300) return body.claimToken;
    const current = body?.details?.current;
    if (answer.status !== 409 || !current) {
      throw new Error(`${answer.status} on POST /leases/claim: ${answer.text.slice(0, 300)}`);
    }
    const who = current.person?.name
      ? `${current.holder} (${current.person.name})`
      : current.holder;
    throw new Error(
      `another sweep runs in this account: ${who}, since ${current.claimedAt}, its last step at ${current.renewedAt}; if it stopped, its lease lapses at ${current.expiresAt}`
    );
  };

  // A release that fails leaves the lease to lapse within the hour.
  const dropLease = token =>
    request(conn, '/leases/release', {
      method: 'POST',
      body: {resource: SWEEP_LEASE, holder, claimToken: token},
      env
    });

  // A stale folder summary waits a week from its writing, unless a quarter of the folder's pieces
  // changed since; one with no date is due. Null when due, else what it waits for.
  const waitingOf = async folder => {
    const {frontmatter} = await api('GET', `/sections/${folder.recordId}/fm?fields=-body`);
    const written = Date.parse(frontmatter?.agent?.derived_at);
    if (Number.isNaN(written) || written + FOLDER_WAIT_MS <= now().getTime()) return null;
    const since = new Date(written).toISOString();
    const rows = await piecesSince(path => api('GET', path), folder.folder, since, 'filePath');
    if (rows.length >= FOLDER_SHARE * folder.pieces) return null;
    const due = new Date(written + FOLDER_WAIT_MS).toISOString().slice(0, 10);
    return {folder: folder.folder, changed: rows.length, pieces: folder.pieces, due};
  };

  const measure = async () => {
    const [lint, summary] = await Promise.all([
      api('GET', '/system/lint'),
      api('GET', '/suggestions/summary')
    ]);
    const by = summary.byKind ?? {};
    const enrichment = lint.coverage?.enrichment;
    const folders = enrichment?.folders ?? [];
    // The server counts notes alone, and a folder's `_about.md` is none of them.
    const bare = folders.filter(folder => !folder.summary);
    const stale = folders.filter(folder => folder.stale);
    const waits = await pool(stale.map(folder => () => waitingOf(folder)));
    const staleFolders = stale.filter((_, i) => waits[i] === null);
    return {
      lint,
      counts: {
        enrichBackfill: (enrichment?.unenriched ?? 0) + bare.length,
        enrichStale: (by.agentEnrichmentStale ?? 0) + staleFolders.length,
        newTag: by.newTag ?? 0,
        tagSuggestion: by.tagSuggestion ?? 0,
        edgeType: by.edgeType ?? 0,
        duplicate: by.duplicate ?? 0,
        compactionCandidate: by.compactionCandidate ?? 0,
        report: (by.inefficiencyDetected ?? 0) + (by.infrastructureUpgrade ?? 0),
        enrichOversized: lint.checks?.oversizedSummaries?.count ?? 0
      },
      lists: {
        backfill: [
          ...(enrichment?.unenrichedRecords ?? []),
          ...bare.map(({recordId, folder}) => ({recordId, filePath: folder}))
        ],
        staleFolders: staleFolders.map(({recordId, folder}) => ({recordId, folder})),
        // by record id, which the enrichment reads as the folder a `_about.md` composes
        oversized: (lint.checks?.oversizedSummaries?.samples ?? []).map(item => item.id),
        waiting: waits.filter(Boolean)
      }
    };
  };

  // The lint read fresh at the end, so a sweep never reads done over a failing check; `read` is one that
  // nothing ran after. An advisory check counts toward neither, and its lists say what splitting before
  // `begin` left.
  const closingLint = async (read = null) => {
    const lint = read ?? (await api('GET', '/system/lint'));
    const failing = Object.fromEntries(
      Object.entries(lint.checks ?? {})
        .filter(([, check]) => check?.count > 0 && !check.advisory)
        .map(([name, {count, samples}]) => [name, {count, samples}])
    );
    return {
      lint: {ok: lint.ok, totalIssues: lint.totalIssues, failing},
      sizeBound: (lint.checks?.sizeBound?.samples ?? []).map(
        ({filePath, role, bytes, bound, remedy}) => ({filePath, role, bytes, bound, remedy})
      ),
      ungroupedPieces: (lint.checks?.ungroupedPieces?.samples ?? []).map(
        ({filePath, role, ungrouped}) => ({filePath, role, ungrouped})
      ),
      smallSplits: (lint.checks?.smallSplits?.samples ?? []).map(
        ({filePath, role, bytes, bound}) => ({filePath, role, bytes, bound})
      ),
      // null: the server has no such check.
      emptyHeadings: lint.checks?.emptyHeadings
        ? (lint.checks.emptyHeadings.samples ?? []).map(({filePath, headings}) => ({
            filePath,
            headings
          }))
        : null,
      // The server lists 10 of these at most.
      unlisted: Object.fromEntries(
        ['ungroupedPieces', 'smallSplits', 'emptyHeadings']
          .map(name => [name, lint.checks?.[name]])
          .map(([name, check]) => [name, (check?.count ?? 0) - (check?.samples?.length ?? 0)])
          .filter(([, more]) => more > 0)
      )
    };
  };

  // The last pass's reports, one a holder, or that the holder left none; a report older than the
  // sweep is another sweep's.
  const passReportsOf = (state, kind) =>
    (state.holders?.[kind] ?? []).map(holder => {
      const report = jsonOf(readText(reportPathFor(holder, env)));
      return report?.resolvedAt >= state.started ? {holder, ...report} : {holder, missing: true};
    });

  const reportsOf = (state, kind) => passReportsOf(state, kind).filter(report => !report.missing);

  // Ids the last pass released back; an empty set leaves the floor to the counts.
  const reopenedBy = (state, kind) =>
    new Set(reportsOf(state, kind).flatMap(report => report.reopened ?? []));

  // The record ids of the notes an enrichment agent of `kind` left unjudged in this sweep.
  const skippedIn = (state, kind) => new Set((state.skipped[kind] ?? []).map(n => n.recordId));

  // Paged by the items a page holds, never by the limit asked: the server caps a page.
  const pendingItems = async kind => {
    const items = [];
    for (let offset = 0; ;) {
      const page = await api(
        'GET',
        `/suggestions?kind=${kind}&status=pending&limit=100&offset=${offset}`
      );
      if (!page.items.length) break;
      for (const {id, payload, created} of page.items) items.push({id, payload, created});
      offset += page.items.length;
      if (offset >= page.total) break;
    }
    return items;
  };

  // The raw inbox is the person's, a log is expire-logs' to delete, and a suggestion with no `rule` or no
  // `filePath` is one that an agent filed, which asks a person.
  const isExpired = ({payload: {rule, type, filePath}}) =>
    rule && type !== 'log' && typeof filePath === 'string' && !filePath.startsWith('raw/');

  // The scan settles each suggestion of its own whose note no longer qualifies, so it runs before the
  // list is read: one that another note uses as a source, or that the person kept.
  const archiveExpired = async () => {
    const scan = await api('POST', '/maintenance/find-retention-candidates', {optional: true});
    if (scan.skipped) return scan;
    const expired = (await pendingItems('archiveCandidate')).filter(isExpired);
    const body = {ops: [{op: 'set', path: '/status', value: 'archived'}]};
    const settled = await pool(
      expired.map(({payload: {recordId, filePath, ageDays}}) => async () => {
        try {
          await api('PATCH', `/sections/${recordId}/fm`, {body});
          return {filePath, ageDays};
        } catch (error) {
          return {filePath, error: error.message};
        }
      })
    );
    const {archived = [], errors = []} = Object.groupBy(settled, row =>
      'error' in row ? 'errors' : 'archived'
    );
    return {archived, errors};
  };

  // What `begin` settles by itself, with nothing written: the scan would write its list, so the notes are
  // as it last listed them.
  const wouldSettle = async () => {
    const [{logs = []}, {tags = []}, listed] = await Promise.all([
      api('POST', '/maintenance/expire-logs?dryRun=1', {optional: true}),
      api('POST', '/maintenance/gc-tags?dryRun=1', {optional: true}),
      pendingItems('archiveCandidate')
    ]);
    const named = ({filePath, ageDays}) => ({filePath, ageDays});
    return {
      logs: logs.map(named),
      notes: listed.filter(isExpired).map(({payload}) => named(payload)),
      tags
    };
  };

  const actionSet = () => (opts.include ?? ALL_KINDS).filter(k => !opts.exclude.includes(k));

  // The nonce keeps two sweeps of one day apart: their holders name worksheet and report files.
  const holderFor = (state, kind, i) =>
    `sweep-${state.started.slice(0, 10)}-${state.nonce}${kind}-r${state.round}p${state.passes[kind]}${i > 0 ? `-${i}` : ''}`;

  // The driver makes and removes each agent's folder, so no agent ever removes anything.
  const scratchFor = (state, holder) => join(state.scratch, `scratch-${fileSafe(holder)}`);

  const shard = (state, entry, spec, records) => {
    const {kind} = entry;
    const label = kind.replace('enrich_', '');
    const per = PER_AGENT[kind];
    for (let i = 0; i < records.length && entry.agents.length < MAX_STALE_AGENTS; i += per) {
      const part = records.slice(i, i + per);
      const file = join(
        state.scratch,
        `sweep-${label}-r${state.round}p${state.passes[kind]}-${entry.agents.length}.txt`
      );
      writeFileSync(file, part.join('\n') + '\n');
      entry.agents.push({
        ...spec,
        recordsFile: file,
        records: part.length,
        holder: holderFor(state, kind, entry.agents.length)
      });
    }
  };

  // The suggestions it rejected of `rows`. An answer that refuses leaves them pending, and no agent's.
  const reject = async rows => {
    if (rows.length === 0) return [];
    try {
      const items = rows.map(({id}) => ({id, decision: 'reject'}));
      const {results} = await api('POST', '/suggestions/resolve-batch', {body: {items}});
      const settled = new Set(results.filter(result => !result.error).map(({id}) => id));
      return rows.filter(({id}) => settled.has(id));
    } catch {
      return [];
    }
  };

  const buildDispatch = async (state, kind, count, lists) => {
    state.passes[kind] = (state.passes[kind] ?? 0) + 1;
    const entry = {kind, count, pass: PASS_FOR[kind], agents: []};
    if (kind === 'enrichBackfill') {
      const skipped = skippedIn(state, kind);
      const worklist = lists.backfill.filter(r => !skipped.has(r.recordId));
      // A list leaves the skipped notes out, where a limit would take them again.
      if ((count > 100 || skipped.size > 0) && worklist.length) {
        const chunkSize = 50;
        const maxAgents = 4;
        for (let i = 0; i < worklist.length && entry.agents.length < maxAgents; i += chunkSize) {
          const chunk = worklist.slice(i, i + chunkSize);
          const n = entry.agents.length;
          const file = join(
            state.scratch,
            `sweep-chunk-r${state.round}p${state.passes[kind]}-${n}.txt`
          );
          writeFileSync(file, chunk.map(r => r.filePath).join('\n') + '\n');
          entry.agents.push({
            mode: 'backfill',
            recordsFile: file,
            records: chunk.length,
            holder: holderFor(state, kind, n)
          });
        }
      } else if (skipped.size === 0) {
        entry.agents.push({mode: 'backfill', limit: 100, holder: holderFor(state, kind, 0)});
      }
    } else if (kind === 'enrichStale') {
      const skipped = skippedIn(state, kind);
      const pending = await pendingItems('agentEnrichmentStale');
      const isNamed = ({payload: {recordId}}) => typeof recordId === 'string';
      // An agent can file one that names no note, which nobody can refresh, and no page of the app clears.
      const nameless = await reject(pending.filter(item => !isNamed(item)));
      entry.count -= nameless.length;
      state.nameless.push(...nameless.map(({id, payload}) => ({id, payload})));
      const frozen = pending.filter(
        item =>
          isNamed(item) && item.created <= state.started && !skipped.has(item.payload.recordId)
      );
      const named = new Set(frozen.map(item => item.payload.recordId));
      shard(state, entry, {mode: 'stale'}, [
        ...frozen.map(({payload}) => payload.filePath ?? payload.recordId),
        ...lists.staleFolders
          .filter(f => !named.has(f.recordId) && !skipped.has(f.recordId))
          .map(f => f.folder)
      ]);
    } else if (kind === 'enrichOversized') {
      const skipped = skippedIn(state, kind);
      shard(
        state,
        entry,
        {mode: 'refresh', outline: true},
        lists.oversized.filter(id => !skipped.has(id))
      );
    } else if (kind === 'compactionCandidate') {
      const pending = await api(
        'GET',
        '/suggestions?kind=compactionCandidate&status=pending&limit=100'
      );
      const isKept = item => isKeptFolder(item.payload.folderPath);
      const declined = await reject(pending.items.filter(isKept));
      entry.count -= declined.length;
      state.declined.push(...declined.map(item => item.payload.folderPath));
      entry.candidates = pending.items
        .filter(item => !isKept(item))
        .map(item => ({...item.payload, id: item.id}));
    } else {
      const shards = Math.min(4, Math.ceil(count / 100));
      for (let i = 0; i < shards; ++i) {
        entry.agents.push({triageKind: kind, holder: holderFor(state, kind, i), limit: 100});
      }
    }
    return entry;
  };

  const agentSeconds = (kind, agent, count) => {
    if (kind in PER_ITEM_S) return AGENT_START_S + agent.records * PER_ITEM_S[kind];
    if (agent.triageKind) return AGENT_START_S + Math.min(count, agent.limit) * PER_ITEM_S.triage;
    return null;
  };

  const estimateSeconds = dispatch => {
    const seconds = dispatch.flatMap(entry =>
      entry.agents.map(agent => agentSeconds(entry.kind, agent, entry.count))
    );
    return seconds.length > 0 && seconds.every(s => s !== null) ? Math.max(...seconds) : null;
  };

  const drainable = (state, counts) =>
    actionSet().filter(
      kind => counts[kind] > 0 && (!(kind in state.floors) || counts[kind] > state.floors[kind])
    );

  // Whose queue takes a report's follow-up: the checkout's project, '' for none the account has.
  const projectHere = async () => {
    const top = topOf(cwd);
    if (!top) return '';
    const project = await findProject(
      conn,
      identityOf(top),
      path => request(conn, path, {env}),
      env
    );
    return project && !isUndecided(project) ? project.name : '';
  };

  // Advances through the stages; a plan, or null when the round is complete.
  const plan = async (state, counts, lists) => {
    while (state.stage < STAGES.length) {
      const active = STAGES[state.stage].filter(
        kind =>
          actionSet().includes(kind) &&
          counts[kind] > 0 &&
          !(kind in state.floors && counts[kind] <= state.floors[kind]) &&
          (state.passes[kind] ?? 0) < state.maxPasses
      );
      if (active.length > 0) {
        const dispatch = [];
        state.holders = {};
        for (const kind of active) {
          const entry = await buildDispatch(state, kind, counts[kind], lists);
          counts[kind] = entry.count;
          if (entry.agents.length === 0 && !entry.candidates?.length) {
            if (counts[kind] > 0) state.floors[kind] = counts[kind];
            continue;
          }
          const project = entry.pass === 'reports' ? await projectHere() : '';
          for (const agent of entry.agents) {
            agent.scratch = scratchFor(state, agent.holder);
            mkdirSync(agent.scratch, {recursive: true, mode: 0o700});
            Object.assign(agent, startOf(entry.pass, agent, {readsRules, fileTool, project}));
          }
          dispatch.push(entry);
          state.holders[kind] = entry.agents.map(agent => agent.holder).filter(Boolean);
        }
        if (dispatch.length > 0) {
          state.pending = dispatch.map(entry => entry.kind);
          return {
            status: 'dispatch',
            ...named(state.model),
            round: state.round,
            stage: state.stage + 1,
            estimateSeconds: estimateSeconds(dispatch),
            dispatch
          };
        }
      }
      ++state.stage;
    }
    return null;
  };

  const residueOf = counts =>
    Object.fromEntries(ALL_KINDS.filter(k => counts[k] > 0).map(k => [k, counts[k]]));

  const doneOf = (state, counts, reason) => ({
    status: 'done',
    reason,
    rounds: state.trail,
    floors: state.floors,
    skipped: state.skipped ?? {},
    passReports: state.passReports ?? {},
    declined: state.declined,
    nameless: state.nameless,
    residue: residueOf(counts),
    oneShots: state.oneShots
  });

  const allowanceNow = async () =>
    allowanceOf(await api('GET', '/system/status', {optional: true}));

  // A bucket at or under its live reserve ends the sweep; the next one starts from the residue.
  const allowanceStop = async (state, counts) => {
    const allowance = await allowanceNow();
    if (allowance === null || allowance.low.length === 0) return null;
    state.trail.at(-1).after = {...counts};
    return {...doneOf(state, counts, 'allowance'), allowance};
  };

  const endOfRound = (state, counts) => {
    const round = state.trail.at(-1);
    round.after = {...counts};
    const noChange = ALL_KINDS.every(k => round.before[k] === round.after[k]);
    const residue = drainable(state, counts);
    if (residue.length === 0 || state.round >= state.maxRounds || noChange) {
      return doneOf(
        state,
        counts,
        residue.length === 0 ? 'converged' : noChange ? 'noChangeRound' : 'maxRounds'
      );
    }
    ++state.round;
    state.stage = 0;
    state.passes = {};
    state.trail.push({round: state.round, before: {...counts}});
    return null;
  };

  const elapsed = state => Math.round((now().getTime() - Date.parse(state.started)) / 1000);
  const emit = value => out(JSON.stringify(value, null, 2));
  // Left out when none is chosen, so the agents run on the person's own choice, or the lead's model.
  const named = model => (model ? {model} : {});
  const save = (file, state) => writeFileSync(file, JSON.stringify(state, null, 2) + '\n');

  // The one-shots, the counts they leave, and the first plan, which it answers.
  const firstStep = async (file, leaseToken, model) => {
    const oneShots = {};
    // expire-logs is a one-shot, not a kind to triage: a log's expiry is settled policy, with
    // nothing to judge, and nothing else drains it.
    [oneShots.cleanupLint, oneShots.embedPending, oneShots.expireLogs, oneShots.gcTags] =
      await Promise.all([
        api('POST', '/maintenance/cleanup-lint'),
        api('POST', '/maintenance/embed-pending'),
        api('POST', '/maintenance/expire-logs', {optional: true}),
        api('POST', '/maintenance/gc-tags', {optional: true})
      ]);
    // Counted before the passes; the closing lint names what they leave.
    delete oneShots.cleanupLint.needsReview;
    // Once expired logs are gone, so that none is archived.
    oneShots.archiveExpired = await archiveExpired();
    // After the one-shots, which can close or file what the passes drain.
    const {counts, lists, lint} = await measure();
    const state = {
      scratch: agentFolder(dirname(file), env),
      started: now().toISOString(),
      nonce: `${randomBytes(3).toString('hex')}-`,
      include: opts.include,
      exclude: opts.exclude,
      model,
      maxPasses: opts.maxPasses,
      maxRounds: opts.maxRounds,
      round: 1,
      stage: 0,
      passes: {},
      floors: {},
      holders: {},
      skipped: {},
      declined: [],
      nameless: [],
      pending: [],
      oneShots,
      leaseToken,
      trail: [{round: 1, before: {...counts}}]
    };
    // The round's counts have not moved, so `endOfRound` always ends it here.
    const result = (await plan(state, counts, lists)) ?? endOfRound(state, counts);
    if (result.status === 'done') {
      Object.assign(result, {waitingFolders: lists.waiting}, await closingLint(lint));
      await dropLease(leaseToken);
      dropAgentFolder(state.scratch);
    }
    save(file, state);
    return {state: file, elapsedSeconds: elapsed(state), ...result};
  };

  if (command === 'begin') {
    const harness = callerOf([], env);
    const {model} = await modelFor((path, o) => request(conn, path, {...o, env}), {
      harness,
      job: 'sweep',
      named: opts.model,
      env,
      inherits: readerOf(harness, env)?.sweepLead === ''
    });
    const allowance = await allowanceNow();
    if (opts.dryRun) {
      const {counts, lists, lint} = await measure();
      const {items} = await api('GET', `/leases?resource=${encodeURIComponent(SWEEP_LEASE)}`);
      const running = items.find(lease => lease.holder !== holder);
      emit({
        dryRun: true,
        ...named(model),
        ...(running ? {running} : {}),
        allowance,
        actionSet: actionSet(),
        counts,
        wouldRun: actionSet().filter(k => counts[k] > 0),
        wouldSettle: await wouldSettle(),
        waitingFolders: lists.waiting,
        ...(await closingLint(lint))
      });
      return;
    }
    if (allowance !== null && allowance.low.length > 0) {
      const {counts} = await measure();
      emit({status: 'done', reason: 'allowance', allowance, residue: residueOf(counts)});
      return;
    }
    const file = resolve(opts.state ?? join(readySweepDir(env), 'state.json'));
    // This session's earlier sweep left its token, so beginning again keeps its own lease.
    const leaseToken = await takeLease(jsonOf(readText(file))?.leaseToken);
    let begun;
    try {
      begun = await firstStep(file, leaseToken, model);
    } catch (error) {
      // No file holds its token yet, so it would stay held until it lapses.
      await dropLease(leaseToken).catch(() => null);
      throw error;
    }
    emit(begun);
    return;
  }

  const file = resolve(opts.state ?? join(sweepDir(env), 'state.json'));
  const state = JSON.parse(readFileSync(file, 'utf8'));
  if (!isFromAgentFolder(join(String(state.scratch), 'x'), dirname(file)))
    throw new Error(
      `[pc] ${file} names a folder that no sweep made, so nothing ran. Run begin again.`
    );
  state.leaseToken = await takeLease(state.leaseToken);
  // A lapsed lease comes back under a new token, which a step that fails would lose.
  save(file, state);
  // A lead can run ahead of agents that work in the background, and then counts their work as not done.
  const unreported = (state.pending ?? [])
    .filter(kind => HARNESSED.has(PASS_FOR[kind]))
    .flatMap(kind => passReportsOf(state, kind).filter(report => report.missing))
    .map(({holder}) => holder);
  if (unreported.length > 0 && !opts.answered) {
    emit({
      state: file,
      status: 'waiting',
      unreported,
      then: 'Wait for each of these agents that has not answered you. Once every one has, run next with --answered.'
    });
    return;
  }
  // The last plan's agents have returned.
  for (const holder of Object.values(state.holders ?? {}).flat()) {
    rmSync(scratchFor(state, holder), {recursive: true, force: true});
  }
  opts.include = state.include;
  opts.exclude = state.exclude;
  const {counts, lists} = await measure();
  // For each kind the last plan dispatched: a pending set the pass released back whole is a floor
  // now, its items named; a count that stopped dropping is a stuck floor; a count above one reopens.
  state.skipped ??= {};
  // A sweep that an earlier version began has neither.
  state.declined ??= [];
  state.nameless ??= [];
  // Each decision by name from the harness's own file, since an agent's reply can drop it.
  state.passReports ??= {};
  for (const kind of state.pending ?? []) {
    if (HARNESSED.has(PASS_FOR[kind])) {
      state.passReports[kind] = [...(state.passReports[kind] ?? []), ...passReportsOf(state, kind)];
    }
  }
  const floored = {};
  for (const kind of state.pending ?? []) {
    if (PASS_FOR[kind] === 'enrich') {
      const known = skippedIn(state, kind);
      const fresh = reportsOf(state, kind)
        .flatMap(report => report.skipped ?? [])
        .filter(note => !known.has(note.recordId));
      if (fresh.length > 0) state.skipped[kind] = [...(state.skipped[kind] ?? []), ...fresh];
    }
    const before = state.trail.at(-1).before[kind];
    const last = state.lastCounts?.[kind] ?? before;
    if (counts[kind] > 0) {
      const reopened = reopenedBy(state, kind);
      if (counts[kind] <= reopened.size) {
        const pending = await pendingItems(kind);
        if (pending.length > 0 && pending.every(item => reopened.has(item.id))) {
          state.floors[kind] = counts[kind];
          state.skipped[kind] = pending;
          floored[kind] = pending;
          continue;
        }
      }
    }
    if (counts[kind] > 0 && counts[kind] >= last) state.floors[kind] = counts[kind];
    else if (kind in state.floors && counts[kind] > state.floors[kind]) delete state.floors[kind];
  }
  state.lastCounts = {...counts};
  state.pending = [];
  let result = (await allowanceStop(state, counts)) ?? (await plan(state, counts, lists));
  if (!result) {
    result = endOfRound(state, counts);
    if (!result) result = await plan(state, counts, lists);
    // the next round had nothing to dispatch
    if (!result) result = endOfRound(state, counts);
  }
  if (result.status === 'dispatch' && Object.keys(floored).length > 0) result.skipped = floored;
  if (result.status === 'done') {
    const usage = readerOf(callerOf([], env), env)?.usageSince(state.started, env) ?? null;
    // The notes the passes wrote last may still wait for the server's own embed pass.
    const embedAtClose = await api('POST', '/maintenance/embed-pending').catch(error => ({
      error: error.message
    }));
    Object.assign(
      result,
      {waitingFolders: lists.waiting, embedAtClose},
      await closingLint(),
      usage === null ? {} : {usage}
    );
    await dropLease(state.leaseToken);
    dropAgentFolder(state.scratch);
  }
  save(file, state);
  emit({state: file, elapsedSeconds: elapsed(state), ...result});
};
