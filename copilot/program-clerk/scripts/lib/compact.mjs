// The agent writes only the summary.

import {randomBytes} from 'node:crypto';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {STATUS_CODES} from 'node:http';
import {hostname} from 'node:os';
import {basename, dirname, join} from 'node:path';
import {asksHelp, commandOf} from './args.mjs';
import {FRAME_FILES, fileSafe} from './common.mjs';
import {jsonOf, keyedConnection, request} from './http.mjs';
import {pool} from './pool.mjs';
import {agentFolder, dropAgentFolder, isFromAgentFolder} from './sandbox.mjs';
import {sweepDir, sweepRoot} from './sweep-files.mjs';

// Repeated passes read better than one summary of everything.
const PASS_CAP = 20;
const CLAIM_TTL_S = 3600;
const NOTE = 'note:';
// As the server's scan counts a piece as cold: the days since its last edit, by its type.
const HOT_DAYS = {query: 90, project: 180, permanent: 365};
const HOT_DAYS_ELSE = 180;
const DAY_MS = 86400000;

// Notes that the data model (`skills/wrap/references/data-model.md`) keeps, or retires by a rule of its
// own, and topics, whose every note stands alone: none goes by its age.
const KEPT =
  /^(?:projects\/[^/]+\/(?:archive|corpus|decisions|design|feedback|learnings|plans|queue|queue-archive|research|stack)|topics|_rules|_admin)(?:\/|$)/;
export const isKeptFolder = folder => KEPT.test(folder);

export const USAGE = `usage:
  compact.mjs plan <folder> [--keep=N | --before=YYYY-MM-DD] [--holder=H] [--out=FILE]
  compact.mjs execute (<folder> | --plan=FILE) [--summary=FILE] [--related=[[a]],[[b]]] [--dry-run]
  compact.mjs release (<folder> | --plan=FILE)`;

class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

// Exit 3: refused before the first write.
const refused = message => Object.assign(new Error(message), {exitCode: 3});

export const planPathFor = (folder, env = process.env) =>
  join(sweepDir(env), `compact-${fileSafe(folder)}.json`);

const COMMANDS = {
  plan: {words: 1, values: ['keep', 'before', 'holder', 'out']},
  execute: {words: 1, values: ['plan', 'summary', 'related'], flags: ['dry-run']},
  release: {words: 1, values: ['plan']}
};

const optionsOf = argv => {
  const {command, opts: given} = commandOf(argv, COMMANDS, USAGE);
  const {
    _: [folder],
    keep,
    before = null,
    related = '',
    ...rest
  } = given;
  const opts = {
    ...rest,
    folder: folder?.replace(/\/+$/, '') ?? null,
    keep: keep === undefined ? null : Number(keep),
    before,
    related: related
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
  };
  if (opts.keep !== null && (!Number.isInteger(opts.keep) || opts.keep < 0)) {
    throw new TypeError('--keep must be a whole number, 0 or more');
  }
  if (opts.keep !== null && opts.before !== null) {
    throw new TypeError('--keep and --before are mutually exclusive');
  }
  if (command === 'plan' && !opts.folder) throw new TypeError(`plan needs a folder\n${USAGE}`);
  if (command !== 'plan' && !opts.folder && !opts.plan) {
    throw new TypeError(`${command} needs a folder or --plan\n${USAGE}`);
  }
  return {command, opts};
};

export const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A related-to or contradicts row can be the server's mirror of the piece's own link, which moves
// with the record, so only a note whose text names the piece breaks. A text that could not be read
// counts.
export const namesPiece = (text, path) => {
  if (text === null) return true;
  const stem = path.replace(/\.md$/, '');
  const base = escapeRegExp(stem.split('/').pop());
  return new RegExp(`${escapeRegExp(stem)}(?![\\w-])|\\[\\[${base}(?:\\]\\]|[|#])`).test(text);
};

const isHot = ({type, created, updated}, now) =>
  now - Date.parse(updated ?? created) < (HOT_DAYS[type] ?? HOT_DAYS_ELSE) * DAY_MS;

const selectionOf = (pieces, opts) => {
  const chosen =
    opts.before !== null
      ? pieces.filter(p => String(p.created) < opts.before)
      : opts.keep !== null
        ? pieces.slice(0, Math.max(0, pieces.length - opts.keep))
        : pieces.slice(0, Math.floor(pieces.length / 2));
  return {selected: chosen.slice(0, PASS_CAP), truncated: chosen.length > PASS_CAP};
};

// By month, widened to quarter, then year, until a section holds about five pieces or more.
const groupsOf = selected => {
  const monthOf = p => String(p.created).slice(0, 7);
  const quarterOf = p =>
    `${String(p.created).slice(0, 4)}-Q${Math.ceil(+String(p.created).slice(5, 7) / 3)}`;
  const yearOf = p => String(p.created).slice(0, 4);
  const most = Math.ceil(selected.length / 5);
  let keyOf = monthOf;
  if (new Set(selected.map(monthOf)).size > most) keyOf = quarterOf;
  if (new Set(selected.map(keyOf)).size > most) keyOf = yearOf;
  const groups = {};
  for (const piece of selected) (groups[keyOf(piece)] ??= []).push(piece.filePath);
  return groups;
};

const bodyOf = doc => {
  const text = String(doc);
  return text.startsWith('---\n') ? text.slice(text.indexOf('\n---\n', 4) + 5) : text;
};

const writeJson = (path, value) => {
  mkdirSync(dirname(path), {recursive: true, mode: 0o700});
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
};

const today = () => new Date().toISOString().slice(0, 10);

export const run = async (
  argv,
  {env = process.env, out = text => console.log(text), now = () => new Date()} = {}
) => {
  if (asksHelp(argv)) {
    out(USAGE);
    return 0;
  }
  const {command, opts} = optionsOf(argv);
  if (command === 'plan' && isKeptFolder(opts.folder)) {
    throw refused(
      `${opts.folder} is kept by the data model: its notes retire by a rule of their own, or never, and none by its age`
    );
  }
  const conn = keyedConnection(env);

  const api = async (method, path, body) => {
    const answer = await request(conn, path, {method, body, env});
    if (answer === null) throw new Error(`no answer on ${method} ${path}`);
    const json = jsonOf(answer.text);
    if (answer.status < 200 || answer.status > 299) {
      throw new ApiError(
        answer.status,
        json?.code ?? 'httpError',
        json?.error ?? `${answer.status} ${STATUS_CODES[answer.status] ?? ''} on ${method} ${path}`
      );
    }
    return json ?? answer.text;
  };

  const releaseWork = async claim => {
    try {
      await api('POST', '/leases/release', {holder: claim.holder, claimToken: claim.claimToken});
      return 'released';
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      return error.status === 404
        ? 'lapsed'
        : {status: error.status, code: error.code, message: error.message};
    }
  };

  // The whole selection or nothing, so the summary's range has no hole.
  const claimSelection = async paths => {
    const holder = opts.holder ?? `compact-${hostname()}-${randomBytes(3).toString('hex')}`;
    const answer = await api('POST', '/leases/claim', {
      holder,
      resources: paths.map(path => NOTE + path),
      ttlSeconds: CLAIM_TTL_S
    });
    const claim = answer.claimToken
      ? {holder, claimToken: answer.claimToken, expiresAt: answer.expiresAt}
      : null;
    if (answer.held.length) {
      if (claim) await releaseWork(claim);
      const held = answer.held.map(
        h => `${h.resource.slice(NOTE.length)} (${h.holder}, until ${h.expiresAt ?? 'released'})`
      );
      throw refused(
        `another pass holds ${answer.held.length} selected piece(s) — nothing claimed:\n  ${held.join('\n  ')}`
      );
    }
    return claim;
  };

  /** Fills each piece's body; resolves to the links from outside the selection that will break. */
  const gather = async selected => {
    const selectedIds = new Set(selected.map(p => p.recordId));
    const candidates = [];
    await pool(
      selected.map(piece => async () => {
        piece.body = bodyOf(await api('GET', `/notes/${piece.filePath}`));
        try {
          for (let offset = 0; ;) {
            const back = await api(
              'GET',
              `/sections/${piece.recordId}/backlinks?limit=100&offset=${offset}`
            );
            const items = back.items ?? [];
            for (const row of items)
              if (row.fromRecord && !selectedIds.has(row.fromRecord.recordId))
                candidates.push({
                  archived: piece.filePath,
                  from: row.fromRecord.filePath,
                  title: row.fromRecord.title,
                  edgeType: row.edge?.type
                });
            offset += items.length;
            if (items.length === 0 || offset >= (back.total ?? offset)) break;
          }
        } catch {
          // the links are advice for the summary, so a piece whose links can't be read lists none
        }
      })
    );
    const linkerText = new Map();
    await pool(
      [...new Set(candidates.map(b => b.from))].map(from => async () => {
        try {
          linkerText.set(from, String(await api('GET', `/notes/${from}`)));
        } catch {
          linkerText.set(from, null);
        }
      })
    );
    return candidates.filter(b => namesPiece(linkerText.get(b.from), b.archived));
  };

  const plan = async () => {
    const prefix = `${opts.folder}/`;
    const pieces = [];
    let hasAbout = false;
    for (let offset = 0; ;) {
      const page = await api(
        'GET',
        `/sections?filePrefix=${encodeURIComponent(prefix)}&limit=100&offset=${offset}&fields=-body&sort=created`
      );
      if (!page.items.length) break;
      for (const record of page.items) {
        // A subfolder's piece and an earlier summary are compacted already, the folder's own files
        // are no pieces, and a state note is kept by its own command.
        const relative = record.filePath.slice(prefix.length);
        if (relative.includes('/') || relative.startsWith('_summary-')) continue;
        if (relative === '_about.md') hasAbout = true;
        if (FRAME_FILES.has(relative)) continue;
        if (record.status === 'archived' || record.status === 'superseded') continue;
        if (record.type === 'state') continue;
        pieces.push({
          recordId: record.recordId,
          filePath: record.filePath,
          title: record.title,
          type: record.type,
          created: record.created,
          updated: record.updated
        });
      }
      offset += page.items.length;
    }
    pieces.sort((a, b) => String(a.created).localeCompare(String(b.created)));

    const cold = pieces.filter(piece => !isHot(piece, now()));
    const editedLately = pieces.length - cold.length;
    const {selected, truncated} = selectionOf(cold, opts);
    if (!selected.length) {
      throw refused(
        `nothing to archive in ${opts.folder} (${pieces.length} pieces${editedLately ? `, ${editedLately} edited lately` : ''}, selection empty)`
      );
    }
    const range = `${String(selected[0].created).slice(0, 10)}-to-${String(selected.at(-1).created).slice(0, 10)}`;
    const outPath = opts.out ?? planPathFor(opts.folder, env);
    const summaryFile = join(
      agentFolder(sweepDir(env), env),
      `compact-${fileSafe(opts.folder)}.summary.md`
    );

    const claim = await claimSelection(selected.map(p => p.filePath));
    let backlinks;
    // A copy the agent reads unasked, beside the file it writes, where that is not the plan's folder.
    const readable = opts.out ?? join(dirname(summaryFile), basename(outPath));
    try {
      const about = hasAbout ? bodyOf(await api('GET', `/notes/${prefix}_about.md`)) : null;
      backlinks = await gather(selected);
      const sheet = {
        folder: opts.folder,
        mode:
          opts.before !== null
            ? `before ${opts.before}`
            : opts.keep !== null
              ? `keep ${opts.keep}`
              : 'oldest half',
        generatedAt: new Date().toISOString(),
        about,
        totalPieces: pieces.length,
        editedLately,
        selectedCount: selected.length,
        remainingAfter: pieces.length - selected.length,
        truncatedToCap: truncated,
        summaryPath: `${opts.folder}/_summary-${range}.md`,
        summaryFile,
        suggestedGroups: groupsOf(selected),
        inboundBacklinks: backlinks,
        selected
      };
      writeJson(readable, sheet);
      writeJson(outPath, {...sheet, claim});
    } catch (error) {
      // No file holds the batch's token yet, so it would stay held until it lapses.
      if (claim) await releaseWork(claim).catch(() => null);
      throw error;
    }
    out(
      `plan: ${readable} — archive ${selected.length} of ${pieces.length} pieces (${range})${editedLately ? `, ${editedLately} edited lately stay` : ''}${truncated ? ` [capped at ${PASS_CAP} — re-run after this pass]` : ''}, ${backlinks.length} external inbound link(s)${claim ? `; claimed as ${claim.holder}` : ''}`
    );
    out(`summary file: ${summaryFile}`);
    return 0;
  };

  const execute = async () => {
    const sheet = JSON.parse(readFileSync(opts.plan ?? planPathFor(opts.folder, env), 'utf8'));
    if (!opts.summary && !isFromAgentFolder(String(sheet.summaryFile), sweepRoot(env))) {
      throw refused('the plan names a summary file that no plan made — nothing written');
    }
    const body = readFileSync(opts.summary ?? sheet.summaryFile, 'utf8');
    if (body.trim().length < 100) {
      throw refused('summary body is suspiciously short (< 100 chars) — nothing written');
    }
    const folderTag = sheet.folder.split('/').pop();
    const range = sheet.summaryPath.match(/_summary-(.+)\.md$/)[1].replace('-to-', ' to ');

    const moves = sheet.selected.map(piece => ({
      from: piece.filePath,
      to: `${sheet.folder}/archive/${String(piece.created).slice(0, 4)}/${piece.filePath.split('/').pop()}`
    }));
    if (opts.dryRun) {
      out(JSON.stringify({dryRun: true, wouldWrite: sheet.summaryPath, wouldMove: moves}, null, 2));
      return 0;
    }

    await api('PUT', `/notes/${sheet.summaryPath}`, {
      frontmatter: {
        title: `${folderTag} — summary ${range}`,
        tags: ['summary', folderTag, 'archived-history'],
        created: today(),
        updated: today(),
        status: 'active',
        type: 'meta',
        ...(opts.related.length ? {related: opts.related} : {})
      },
      body
    });

    const report = {
      summaryWritten: sheet.summaryPath,
      archived: [],
      failures: [],
      remainingInFolder: sheet.remainingAfter,
      inboundLinksNowBroken: sheet.inboundBacklinks
    };
    for (const move of moves) {
      try {
        await api('POST', `/notes/move`, {
          ...move,
          ...(sheet.claim && {claimToken: sheet.claim.claimToken})
        });
        report.archived.push(`${move.from} → ${move.to}`);
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        report.failures.push({
          ...move,
          status: error.status,
          code: error.code,
          message: error.message
        });
      }
    }
    if (sheet.claim) report.claim = await releaseWork(sheet.claim);
    // Nothing else runs the scan again, so the folder's compactionCandidate would stay pending.
    try {
      const {qualifying, autoResolved} = await api(
        'POST',
        '/maintenance/find-compaction-candidates'
      );
      report.rescan = {qualifying, autoResolved: autoResolved};
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      report.rescan = {status: error.status, code: error.code, message: error.message};
    }
    dropAgentFolder(dirname(sheet.summaryFile));
    out(JSON.stringify(report, null, 2));
    return report.failures.length ? 1 : 0;
  };

  const release = async () => {
    const {claim, summaryFile} = JSON.parse(
      readFileSync(opts.plan ?? planPathFor(opts.folder, env), 'utf8')
    );
    dropAgentFolder(dirname(summaryFile));
    out(JSON.stringify({claim: claim ? await releaseWork(claim) : 'none'}, null, 2));
    return 0;
  };

  try {
    if (command === 'plan') return await plan();
    if (command === 'execute') return await execute();
    return await release();
  } catch (error) {
    if (error instanceof ApiError) {
      throw new Error(`${error.status} ${error.code} — ${error.message}`, {cause: error});
    }
    throw error;
  }
};
