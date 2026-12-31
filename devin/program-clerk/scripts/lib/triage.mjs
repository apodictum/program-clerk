// The agent writes only the judgment, a decisions map over the worksheet `prepare` prints.

import {readFileSync, rmSync} from 'node:fs';
import {asksHelp, commandOf} from './args.mjs';
import {removeSpent} from './common.mjs';
import {keyedConnection} from './http.mjs';
import {everyPage, pool} from './pool.mjs';
import {
  ApiError,
  EDGE_TYPES,
  apiOf,
  bodyOf,
  failureOf,
  refused,
  stopWhenLow,
  thrownFor,
  today,
  writeJson
} from './sweep-api.mjs';
import {endedPass, reportPathFor, takenPass, worksheetPathFor} from './sweep-files.mjs';
import {NEIGHBOR_KEEP, NEIGHBOR_WINDOW, nearestTags, neighborPrefixes} from './tag-distance.mjs';
import {renderTriageIndex, renderTriageItem} from './triage-view.mjs';
import {showPage} from './worksheet-view.mjs';

export const KINDS = ['newTag', 'tagSuggestion', 'edgeType', 'duplicate'];
// `cites` is what a `reject` leaves, so no suggestion is accepted as one.
const DECIDED_TYPES = EDGE_TYPES.filter(type => type !== 'cites');

export const USAGE = `usage:
  triage.mjs prepare <kind> [--limit=N] [--claim] [--holder=H] [--ttl=S] [--scan[=DIST]] [--out=FILE]
  triage.mjs resolve <kind> --worksheet=FILE --decisions=FILE [--label=L] [--dry-run]
  triage.mjs release <kind> --holder=H | --worksheet=FILE
  triage.mjs show --worksheet=FILE [--page=P]
kinds: ${KINDS.join(' | ')}`;

const COMMANDS = {
  prepare: {
    words: 1,
    values: ['limit', 'holder', 'ttl', 'out'],
    flags: ['claim'],
    either: ['scan']
  },
  resolve: {words: 1, values: ['worksheet', 'decisions', 'label'], flags: ['dry-run']},
  release: {words: 1, values: ['holder', 'worksheet']},
  // A worksheet names its own kind.
  show: {values: ['worksheet', 'page']}
};

export const optionsOf = argv => {
  const {command, opts: given} = commandOf(argv, COMMANDS, USAGE);
  const {
    _: [kind = null],
    limit = 25,
    ttl = null,
    scan = null,
    page = 1,
    ...rest
  } = given;
  if (command !== 'show' && !KINDS.includes(kind)) {
    throw new TypeError(`kind must be one of ${KINDS.join(', ')}\n${USAGE}`);
  }
  const opts = {
    ...rest,
    limit: +limit,
    ttl: ttl && +ttl,
    scan: scan === true ? 0.1 : scan && +scan,
    page: +page
  };
  if (!Number.isInteger(opts.limit) || opts.limit < 1 || opts.limit > 100) {
    throw new TypeError('--limit must be 1..100');
  }
  if (command === 'show' && !opts.worksheet)
    throw new TypeError(`show needs --worksheet\n${USAGE}`);
  return {command, kind, opts};
};

const brief = (context, id) => {
  const record = context?.records?.[id];
  if (!record) return {recordId: id, recordMissing: true};
  return {
    recordId: id,
    filePath: record.filePath,
    title: record.title,
    type: record.type,
    status: record.status,
    updated: record.updated,
    summary: record.summary
  };
};

// A payload's path is the one at filing time; a write to it after a move would bring the old note
// back, so every write takes the current path.
const moved = (payloadPath, briefRecord) =>
  briefRecord.filePath && payloadPath !== briefRecord.filePath
    ? {from: payloadPath, to: briefRecord.filePath}
    : undefined;

/** The suggestions an item of a worksheet stands for: a new tag's has one for each note. */
const idsOf = ({id, records}) => records?.map(record => record.suggestionId) ?? [id];

const stripWikilink = s => s.replace(/^\[\[/, '').replace(/\]\]$/, '');
const pathKey = p => p.replace(/\.md$/, '');

// An exact path wins over a basename hit, wherever it sits; a basename stands in only when a
// single entry has it, since names like decisions and queue repeat in every project folder.
const priorOf = (classifications, toPath) => {
  const want = pathKey(toPath);
  const basenameHits = [];
  for (const [key, type] of Object.entries(classifications)) {
    const got = pathKey(stripWikilink(key));
    if (got === want) return type;
    if (got.split('/').pop() === want.split('/').pop()) basenameHits.push(type);
  }
  return basenameHits.length === 1 ? basenameHits[0] : undefined;
};

// The list route has no tag filter, so the join with the newTag row of the same tag is here. An
// accepted one is in the taxonomy, which `inTaxonomy` shows already.
const COMPANION_STATUSES = ['rejected', 'pending'];
const COMPANION_MOST = 4000;
// The most the server takes in one call.
const TAGS_A_LOOKUP = 50;

const isSkip = decision =>
  decision === null || decision === undefined || decision === 'skip' || decision === 'defer';

// A row filed before the server stamped evidence carries none, and reads as an agent's judgment.
const AGENT_JUDGED = {source: 'agent', asserted: false};
const evidenceOf = item => item.payload?.evidence ?? AGENT_JUDGED;

const show = (opts, env, out) => {
  const worksheet = JSON.parse(readFileSync(opts.worksheet, 'utf8'));
  const items = worksheet.items ?? [];
  const texts = [
    renderTriageIndex(worksheet),
    ...items.map((item, i) => renderTriageItem(worksheet.kind, item, i + 1, items.length))
  ];
  showPage({path: opts.worksheet, texts, page: opts.page, env}, out);
  return 0;
};

export const run = async (
  argv,
  {env = process.env, out = text => console.log(text), warn = text => console.error(text)} = {}
) => {
  if (asksHelp(argv)) {
    out(USAGE);
    return 0;
  }
  const {command, kind, opts} = optionsOf(argv);
  if (command === 'show') return show(opts, env, out);
  const ended = command === 'prepare' ? endedPass(opts.holder, env) : '';
  if (ended) {
    out(ended);
    return 0;
  }
  const conn = keyedConnection(env);

  const ask = apiOf(conn, env);
  const api = async (...call) => (await ask(...call)).data;

  const bodyHead = async path => {
    try {
      const head = bodyOf(await api('GET', `/notes/${path}`)).trimStart();
      const lines = head.split(/\r?\n/).slice(0, 30).join('\n');
      return lines.length > 1500 ? lines.slice(0, 1500) + '…' : lines;
    } catch (error) {
      return `<unreadable: ${error.message}>`;
    }
  };

  const companionNewTags = async wanted => {
    const want = new Set(wanted),
      rows = new Map();
    let truncated = false;
    if (!want.size) return {rows, truncated};
    for (const status of COMPANION_STATUSES) {
      const pageAt = async (offset, limit) => {
        const page = await api(
          'GET',
          `/suggestions?kind=newTag&status=${status}&limit=${limit}&offset=${offset}`
        );
        if (page.total > COMPANION_MOST) truncated = true;
        return page;
      };
      for (const row of await everyPage(pageAt, 100, COMPANION_MOST)) {
        const tag = row.payload?.tag;
        if (!want.has(tag)) continue;
        if (!rows.has(tag)) rows.set(tag, []);
        rows.get(tag).push({
          status: row.status,
          suggestionId: row.id,
          recordId: row.payload?.recordId ?? null,
          filePath: row.payload?.filePath ?? null,
          resolvedBy: row.resolvedBy ?? null,
          resolvedAt: row.resolvedAt ?? null
        });
      }
    }
    return {rows, truncated};
  };

  // Gives back the suggestions of a claim that it still holds, and answers their ids. Each is read first:
  // reopening one that is settled would undo that.
  const giveBack = async (ids, {holder, claimToken}) => {
    const given = await pool(
      ids.map(id => async () => {
        try {
          const {status, claimedBy} = await api('GET', `/suggestions/${id}`);
          if (status !== 'claimed' || claimedBy !== holder) return false;
          await api('POST', `/suggestions/${id}/reopen`, {claimToken});
          return true;
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          return false;
        }
      })
    );
    return ids.filter((_, i) => given[i]);
  };

  // What `prepare` has taken and no worksheet holds yet: its file, and its batch.
  let taken = '';
  let unsaved = null;

  const prepare = async () => {
    if (opts.scan !== null) {
      if (kind !== 'duplicate') throw new TypeError('--scan only applies to duplicate');
    }
    await stopWhenLow(ask);
    if (opts.claim && opts.holder && !opts.out) {
      const file = worksheetPathFor(opts.holder, env);
      const prepared = takenPass(file);
      if (prepared) {
        out(prepared);
        return 0;
      }
      taken = file;
    }
    if (opts.scan !== null) {
      const scan = await api('POST', `/maintenance/find-duplicates?maxDistance=${opts.scan}`);
      warn(`scan: ${JSON.stringify(scan)}`);
    }

    let items,
      holder = null,
      claimed = false,
      claimToken = null,
      claimExpires = null,
      totalPending;
    if (opts.claim) {
      holder = opts.holder ?? `triage-${kind}-${today()}-${Math.random().toString(36).slice(2, 7)}`;
      const response = await api('POST', '/suggestions/claim?expand=context', {
        kind,
        holder,
        limit: opts.limit,
        ...(opts.ttl ? {ttlSeconds: opts.ttl} : {})
      });
      items = response.items;
      claimed = response.claimed > 0;
      claimToken = response.claimToken ?? null;
      claimExpires = response.claimExpires ?? null;
      if (claimed) unsaved = {ids: items.map(item => item.id), claim: {holder, claimToken}};
      totalPending = response.remainingPending + response.claimed;
    } else {
      const response = await api(
        'GET',
        `/suggestions?kind=${kind}&status=pending&limit=${opts.limit}&expand=context`
      );
      items = response.items;
      totalPending = response.total;
    }

    // Concurrent sub-agents share one session folder, so a claimed pass's default file is named by
    // its holder, which is unique to the agent.
    if (opts.claim && !opts.out && holder) opts.out = worksheetPathFor(holder, env);

    const worksheet = {
      kind,
      generatedAt: new Date().toISOString(),
      claimed,
      // Its report is named by it, that of a pass that found nothing included.
      holder,
      claimToken,
      claimExpires,
      totalPending,
      items: []
    };

    if (kind === 'newTag') {
      const groups = new Map();
      for (const item of items) {
        const tag = item.payload.tag;
        if (!groups.has(tag)) {
          groups.set(tag, {
            tag,
            evidence: evidenceOf(item),
            taxonomy: item.context?.tag ?? null,
            records: []
          });
        }
        const record = brief(item.context, item.payload.recordId);
        groups.get(tag).records.push({
          suggestionId: item.id,
          ...record,
          pathMoved: moved(item.payload.filePath, record)
        });
      }
      const prefixNeighbors = async group => {
        const found = new Map();
        const windows = [];
        const fetchWindow = async prefix => {
          const query = `/tags?prefix=${encodeURIComponent(prefix)}&limit=${NEIGHBOR_WINDOW}`;
          const response = await api('GET', query);
          for (const entry of response.items) found.set(entry.tag, entry);
          windows.push({prefix, total: response.total, fetched: response.items.length});
          return response.total > response.items.length;
        };
        let truncated = false;
        for (const prefix of neighborPrefixes(group.tag)) {
          if (await fetchWindow(prefix)) truncated = true;
        }
        // A truncated window drops by usage, so the full candidate brings its closest family back.
        if (truncated) await fetchWindow(group.tag);
        group.neighbors = nearestTags(group.tag, [...found.values()]);
        group.neighborWindows = windows;
      };
      // The server's lookup scores the candidate against every tag's name and description, with
      // exact, alias, and word matches merged in; a server without the route gets prefix windows.
      const lookupNeighbors = async part => {
        const tags = part.map(({tag}) => tag);
        let answer;
        try {
          answer = await api('POST', '/tags/nearest', {tags, k: NEIGHBOR_KEEP});
        } catch (error) {
          if (error instanceof ApiError && (error.status === 404 || error.status === 405)) {
            return false;
          }
          throw error;
        }
        for (const [i, group] of part.entries()) {
          const {items: near, exact} = answer.queries[i];
          const rank = new Map(near.map((item, at) => [item.tag, at]));
          group.neighbors = nearestTags(group.tag, near).sort(
            (x, y) => rank.get(x.tag) - rank.get(y.tag)
          );
          group.exact = exact;
          group.neighborSource = {route: '/tags/nearest', k: NEIGHBOR_KEEP};
        }
        return true;
      };
      worksheet.items = [...groups.values()];
      for (let from = 0; from < worksheet.items.length; from += TAGS_A_LOOKUP) {
        const part = worksheet.items.slice(from, from + TAGS_A_LOOKUP);
        if (!(await lookupNeighbors(part)))
          await pool(part.map(group => () => prefixNeighbors(group)));
        for (const group of part) group.count = group.records.length;
      }
    } else if (kind === 'tagSuggestion') {
      worksheet.items = items.map(item => {
        const record = brief(item.context, item.payload.recordId);
        return {
          id: item.id,
          evidence: evidenceOf(item),
          tag: item.payload.tag,
          inTaxonomy: item.context?.tag?.inTaxonomy ?? null,
          canonical: item.context?.tag?.canonical,
          tagDescription: item.context?.tag?.description,
          record: {...record, pathMoved: moved(item.payload.filePath, record)}
        };
      });
      const {rows: companions, truncated} = await companionNewTags(
        worksheet.items.map(item => item.tag)
      );
      for (const item of worksheet.items) {
        const found = companions.get(item.tag) ?? [];
        item.companionNewTags = found;
        // rejected outranks pending: it is the status the pass's rule acts on
        item.companionVerdict = found.some(row => row.status === 'rejected')
          ? 'rejected'
          : found.some(row => row.status === 'pending')
            ? 'pending'
            : null;
      }
      if (truncated) worksheet.companionScanTruncated = true;
    } else if (kind === 'edgeType') {
      worksheet.items = items.map(item => {
        const from = brief(item.context, item.payload.fromRecord);
        const to = brief(item.context, item.payload.toRecord);
        return {
          id: item.id,
          evidence: evidenceOf(item),
          snippet: item.payload.context,
          from: {...from, pathMoved: moved(item.payload.fromPath, from)},
          to: {...to, pathMoved: moved(item.payload.toPath, to)},
          toPath: item.payload.toPath
        };
      });
      // The source note's own `agent.edge_classifications` is the strongest prior a pass has.
      const sources = [
        ...new Set(worksheet.items.filter(i => !i.from.recordMissing).map(i => i.from.recordId))
      ];
      const fmMaps = new Map();
      await pool(
        sources.map(id => async () => {
          try {
            const response = await api('GET', `/sections/${id}/fm?fields=-body`);
            fmMaps.set(id, response.frontmatter?.agent?.edge_classifications ?? {});
          } catch {
            fmMaps.set(id, {});
          }
        })
      );
      for (const item of worksheet.items) {
        const prior = priorOf(fmMaps.get(item.from.recordId) ?? {}, item.toPath);
        if (prior !== undefined) item.prior = prior;
      }
    } else {
      worksheet.items = await pool(
        items.map(item => async () => {
          const a = brief(item.context, item.payload.aRecord);
          const b = brief(item.context, item.payload.bRecord);
          return {
            id: item.id,
            evidence: evidenceOf(item),
            distance: item.payload.distance,
            a: {
              ...a,
              ...(a.filePath
                ? {
                    pathMoved: moved(item.payload.aPath, a),
                    bodyHead: await bodyHead(a.filePath)
                  }
                : {})
            },
            b: {
              ...b,
              ...(b.filePath
                ? {
                    pathMoved: moved(item.payload.bPath, b),
                    bodyHead: await bodyHead(b.filePath)
                  }
                : {})
            }
          };
        })
      );
    }

    if (opts.out) {
      writeJson(opts.out, worksheet);
      taken = '';
      unsaved = null;
      out(
        `worksheet: ${opts.out} — ${worksheet.items.length} item(s), ${totalPending} pending total${claimed ? `, claimed by ${holder}` : ''}`
      );
    } else out(JSON.stringify(worksheet, null, 2));
    return 0;
  };

  const resolve = async () => {
    if (!opts.worksheet || !opts.decisions) {
      throw new TypeError('resolve needs --worksheet and --decisions');
    }
    const worksheet = JSON.parse(readFileSync(opts.worksheet, 'utf8'));
    if (worksheet.kind !== kind)
      throw refused(`worksheet is for kind ${worksheet.kind}, not ${kind}`);
    const ended = opts.dryRun ? '' : endedPass(worksheet.holder, env);
    if (ended) {
      out(ended);
      return 0;
    }
    const label = worksheet.holder ?? opts.label ?? `triage-${today()}`;

    const keys = new Map(
      worksheet.items.map(item => [kind === 'newTag' ? item.tag : item.id, item])
    );
    const raw = JSON.parse(readFileSync(opts.decisions, 'utf8'));
    // An agent can wrap its map in one key, `decisions`, which is also a tag's name.
    const decisions = (!keys.has('decisions') && raw?.decisions) || raw;
    if (decisions === null || typeof decisions !== 'object')
      throw refused('the decisions file holds no map');
    const unknown = Object.keys(decisions).filter(key => !keys.has(key));
    if (unknown.length) {
      throw refused(`decisions reference keys not in the worksheet: ${unknown.join(', ')}`);
    }

    // What the pass judged and what it left, by how each finding was made, so a report can say
    // which findings no stored fact asserts were left for a person.
    const byEvidence = new Map();
    for (const [key, item] of keys) {
      const {source, asserted} = item.evidence ?? AGENT_JUDGED;
      const at = source + '\t' + asserted;
      if (!byEvidence.has(at)) byEvidence.set(at, {source, asserted, judged: 0, skipped: 0});
      ++byEvidence.get(at)[isSkip(decisions[key]) ? 'skipped' : 'judged'];
    }

    // Everything is checked before the first write: a refused decisions file leaves the queue as
    // it was.
    const plan = {
      batch: [],
      reopen: [],
      tagOps: [],
      fmPatches: [],
      report: {
        kind,
        resolvedBy: label,
        accepted: 0,
        rejected: 0,
        skipped: 0,
        reopened: [],
        failures: [],
        taxonomyAdded: [],
        aliased: [],
        descriptionsUpdated: [],
        tagsAdded: [],
        tagsStripped: [],
        linksTyped: [],
        relatedAdded: [],
        mergeCandidates: [],
        contradictions: [],
        evidence: [...byEvidence.values()]
      }
    };
    const relatedOf = new Map();
    // What each accepted item changes, named in the report once the server took it.
    const changeOf = new Map();

    const skipItem = item => {
      ++plan.report.skipped;
      if (worksheet.claimed) {
        plan.reopen.push(...idsOf(item));
      }
    };

    const blocked = [];
    // What each kind makes of an answer that is no skip.
    const judge = {
      newTag: (tag, item, {action, canonical, description}) => {
        if (action === 'taxonomy') plan.tagOps.push({kind: 'taxonomy', tag, description, item});
        else if (action === 'alias') {
          if (!canonical) throw refused(`alias decision for "${tag}" needs a canonical`);
          plan.tagOps.push({kind: 'alias', tag, canonical, description, item});
        } else if (action === 'reject') plan.tagOps.push({kind: 'reject', tag, item});
        else throw refused(`unknown action "${action}" for tag "${tag}"`);
      },
      tagSuggestion: (id, item, decision) => {
        if (decision === 'accept') {
          if (item.inTaxonomy === false && !item.canonical) blocked.push(`${id} (${item.tag})`);
          plan.batch.push({id, decision: 'accept'});
          changeOf.set(id, ['tagsAdded', {tag: item.tag, record: item.record.filePath}]);
        } else if (decision === 'reject') plan.batch.push({id, decision: 'reject'});
        else throw refused(`unknown decision "${decision}" for ${id}`);
      },
      edgeType: (id, item, decision) => {
        if (decision === 'reject' || decision === 'cites') {
          plan.batch.push({id, decision: 'reject'});
        } else if (DECIDED_TYPES.includes(decision)) {
          plan.batch.push({id, decision: 'accept', edgeType: decision});
          const [from, to] = [item.from.filePath, item.to.filePath ?? item.toPath];
          changeOf.set(id, ['linksTyped', {from, to, edgeType: decision}]);
        } else {
          throw refused(
            `unknown edge decision "${decision}" for ${id} (valid: ${DECIDED_TYPES.join(', ')}, reject, cites, skip)`
          );
        }
      },
      duplicate: (id, item, decision) => {
        const pair = {a: item.a.filePath, b: item.b.filePath};
        if (decision === 'merge-candidate') {
          plan.report.mergeCandidates.push({id, ...pair, distance: item.distance});
          skipItem(item);
          --plan.report.skipped;
        } else if (decision === 'reject') plan.batch.push({id, decision: 'reject'});
        else if (decision === 'related') {
          if (item.a.recordMissing || item.b.recordMissing) {
            throw refused(`related decision for ${id}: a record no longer exists`);
          }
          for (const [note, other] of [
            [item.a, item.b],
            [item.b, item.a]
          ])
            plan.fmPatches.push({
              record: note.recordId,
              value: `[[${pathKey(other.filePath)}]]`,
              id
            });
          plan.batch.push({id, decision: 'accept'});
          relatedOf.set(id, pair);
          plan.report.relatedAdded.push(pair);
        } else if (decision?.action === 'contradiction') {
          plan.batch.push({id, decision: 'reject'});
          plan.report.contradictions.push({id, ...pair, note: decision.note ?? ''});
        } else throw refused(`unknown decision ${JSON.stringify(decision)} for ${id}`);
      }
    }[kind];
    for (const [key, item] of keys) {
      const decision = decisions[key];
      if (isSkip(decision)) skipItem(item);
      else judge(key, item, decision);
    }
    if (blocked.length) {
      throw refused(
        `accepting tags not in the taxonomy — add via the newTag flow first, or defer:\n  ${blocked.join('\n  ')}`
      );
    }

    if (opts.dryRun) {
      out(JSON.stringify({dryRun: true, ...plan, report: undefined}, null, 2));
      return 0;
    }

    const failure = (where, error) => plan.report.failures.push({where, ...failureOf(error)});

    // The suggestions of what failed, which may be claimed still.
    const unsettled = [];

    for (const op of plan.tagOps) {
      const ids = idsOf(op.item);
      let landed = false;
      try {
        if (op.kind === 'taxonomy' || op.kind === 'alias') {
          try {
            const response =
              op.kind === 'taxonomy'
                ? await api('POST', '/tags/taxonomy', {
                    tag: op.tag,
                    ...(op.description ? {description: op.description} : {})
                  })
                : await api('POST', '/tags/aliases', {alias: op.tag, canonical: op.canonical});
            (op.kind === 'taxonomy' ? plan.report.taxonomyAdded : plan.report.aliased).push({
              tag: op.tag,
              ...(op.canonical ? {canonical: op.canonical} : {}),
              linked: response.linked,
              autoAccepted: response.accepted
            });
            plan.report.accepted += response.accepted;
          } catch (error) {
            if (error.code !== 'conflict') throw error;
            // already in the taxonomy, so the add's own accept never fired
            plan.batch.push(...ids.map(id => ({id, decision: 'accept'})));
          }
          landed = true;
          if (op.kind === 'alias' && op.description) {
            await api('PATCH', `/tags/taxonomy/${encodeURIComponent(op.canonical)}`, {
              description: op.description
            });
            plan.report.descriptionsUpdated.push({tag: op.canonical, description: op.description});
          }
        } else {
          for (const record of op.item.records) {
            if (record.recordMissing) continue;
            const response = await api(
              'DELETE',
              `/sections/${record.recordId}/tags/${encodeURIComponent(op.tag)}`
            );
            plan.report.tagsStripped.push({
              tag: op.tag,
              record: record.filePath,
              remaining: response.tags
            });
          }
          plan.batch.push(...ids.map(id => ({id, decision: 'reject'})));
        }
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        failure(`${op.kind}:${op.tag}`, error);
        if (landed) continue;
        ++plan.report.skipped;
        unsettled.push(...ids);
      }
    }

    const unlinked = new Set();
    for (const patch of plan.fmPatches) {
      try {
        await api('PATCH', `/sections/${patch.record}/fm`, {
          ops: [{op: 'add', path: '/related', value: patch.value}]
        });
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        failure(`related:${patch.id}`, error);
        unlinked.add(patch.id);
      }
    }
    // An item whose link failed on either note is skipped once and released for a later pass,
    // never left claimed until its claim lapses.
    for (const id of unlinked) {
      plan.batch = plan.batch.filter(entry => entry.id !== id);
      plan.report.relatedAdded = plan.report.relatedAdded.filter(p => p !== relatedOf.get(id));
      ++plan.report.skipped;
      if (worksheet.claimed) plan.reopen.push(id);
    }

    const nameChange = id => {
      const [list, change] = changeOf.get(id) ?? [];
      if (list) plan.report[list].push(change);
    };
    // Counts and names an item that a run cut short, or a call whose answer was lost, settled as decided.
    const recover = async ({id, decision}) => {
      const outcome = `${decision}ed`;
      try {
        const {status, resolvedBy} = await api('GET', `/suggestions/${id}`);
        if (status !== outcome || resolvedBy !== label) return false;
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        return false;
      }
      ++plan.report[outcome];
      nameChange(id);
      return true;
    };

    for (let i = 0; i < plan.batch.length; i += 100) {
      const items = plan.batch.slice(i, i + 100);
      try {
        const response = await api('POST', '/suggestions/resolve-batch', {
          resolvedBy: label,
          ...(worksheet.claimToken ? {claimToken: worksheet.claimToken} : {}),
          items
        });
        plan.report.accepted += response.accepted;
        plan.report.rejected += response.rejected;
        for (const {id, error} of response.results) {
          if (!error) nameChange(id);
          else if (
            error.code !== 'alreadyResolved' ||
            !(await recover(items.find(item => item.id === id)))
          )
            failure(`resolve:${id}`, {status: 200, ...error});
        }
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        failure('resolve-batch', error);
        for (const item of items) if (!(await recover(item))) unsettled.push(item.id);
      }
    }

    // A lapsed claim reads as pending, so its release answers alreadyPending: released all the same.
    const refusals = await pool(
      plan.reopen.map(id => async () => {
        try {
          await api(
            'POST',
            `/suggestions/${id}/reopen`,
            worksheet.claimToken ? {claimToken: worksheet.claimToken} : undefined
          );
          return null;
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          return error.code === 'alreadyPending' ? null : error;
        }
      })
    );
    for (const [i, id] of plan.reopen.entries())
      if (refusals[i]) failure(`reopen:${id}`, refusals[i]);
      else plan.report.reopened.push(id);

    if (worksheet.claimed) plan.report.reopened.push(...(await giveBack(unsettled, worksheet)));

    plan.report.resolvedAt = new Date().toISOString();
    if (worksheet.holder) {
      plan.report.reportFile = reportPathFor(worksheet.holder, env);
      writeJson(plan.report.reportFile, plan.report);
    }
    out(JSON.stringify(plan.report, null, 2));
    return plan.report.failures.length ? 1 : 0;
  };

  // A holder name can be reused, so the worksheet's token decides what is ours: an item claimed
  // again under the same name answers 409.
  const release = async () => {
    const path = opts.worksheet ?? (opts.holder ? worksheetPathFor(opts.holder, env) : null);
    if (!path) throw new TypeError('release needs --holder or --worksheet');
    let worksheet;
    try {
      worksheet = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      throw new TypeError(`release: no readable worksheet at ${path}`);
    }
    if (!worksheet.claimToken) throw new TypeError(`release: ${path} records no claim token`);
    const ids = worksheet.items.flatMap(item => idsOf(item));
    const given = await giveBack(ids, worksheet);
    writeJson(path, {...worksheet, claimExpires: null});
    out(`released ${given.length} of the ${ids.length} that ${worksheet.holder} claimed`);
    return 0;
  };

  try {
    if (command === 'prepare') return await prepare();
    if (command === 'resolve') {
      const code = await resolve();
      // The decisions have served once resolved, so the agent run alone removes nothing.
      if (code === 0 && !opts.dryRun) removeSpent(opts.decisions);
      return code;
    }
    return await release();
  } catch (error) {
    // Else both would stay held until they lapse.
    if (unsaved) await giveBack(unsaved.ids, unsaved.claim).catch(() => null);
    if (taken) rmSync(taken, {force: true});
    throw thrownFor(error);
  }
};
