// What an agent keeps of its own across sessions on this machine, a note at a time, with the working folder
// that names its checkout.

import {existsSync, readdirSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {basename, join} from 'node:path';
import {claudeFolderOf} from './account-rules.mjs';
import {hashOf, projectsDirOf, readText, stateDir, writePrivate} from './common.mjs';
import {gooseFile, gooseRows} from './goose-home.mjs';
import {homeFolderOf} from './home-folder.mjs';
import {jsonOf} from './http.mjs';
import {isInside} from './sessions/inside.mjs';
import {headOf, rowsIn} from './sessions/rows.mjs';

const namesIn = dir => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

const mtimeOf = file => {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return 0;
  }
};

export const CLAUDE_CODE = 'Claude Code';
export const CODEX = 'Codex';
export const GOOSE = 'Goose';
export const KIRO = 'Kiro';

const dayOfFile = file => new Date(mtimeOf(file)).toISOString().slice(0, 10);

const FRONT = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const DAY = /^\d{4}-\d{2}-\d{2}/;

/** A note's frontmatter fields by name, at any depth, the first of each. */
export const fieldsOf = text => {
  const fields = {};
  for (const line of (FRONT.exec(text)?.[1] ?? '').split(/\r?\n/)) {
    const [, name, value] = /^\s*([A-Za-z]+):\s*(.*)$/.exec(line) ?? [];
    if (name && value && !(name in fields)) fields[name] = value.replace(/^(["'])(.*)\1$/, '$2');
  }
  return fields;
};

/** A note's text without its frontmatter. */
export const bodyOf = text => text.replace(FRONT, '').trim();

const noteAt = (file, place) => {
  const text = readText(file);
  const fields = fieldsOf(text);
  const [first = ''] = bodyOf(text).split(/\r?\n/);
  return {
    ...place,
    agent: CLAUDE_CODE,
    file,
    text,
    body: bodyOf(text),
    changed: mtimeOf(file),
    kind: fields.type ?? '',
    about: fields.description || fields.name || first,
    day: DAY.exec(fields.modified ?? '')?.[0] ?? dayOfFile(file)
  };
};

// The working folder that a transcript beside the memory records, the newest first; '' for none.
const cwdBeside = dir => {
  const transcripts = namesIn(dir)
    .filter(name => name.endsWith('.jsonl'))
    .map(name => join(dir, name))
    .map(file => [mtimeOf(file), file])
    .sort(([a], [b]) => b - a);
  for (const [, file] of transcripts) {
    const cwd = rowsIn(headOf(file), /"cwd"/).find(row => typeof row.cwd === 'string')?.cwd;
    if (cwd) return cwd;
  }
  return '';
};

const INDEX = 'MEMORY.md';

/** Claude Code's auto-memory: a folder a repository, its notes beside the index that a session loads. */
export const claudeCodeMemory = env => {
  const root = projectsDirOf(env);
  return namesIn(root)
    .sort()
    .flatMap(name => {
      const folder = join(root, name, 'memory');
      const files = namesIn(folder)
        .filter(file => file.endsWith('.md') && file !== INDEX)
        .sort();
      if (files.length === 0) return [];
      const cwd = cwdBeside(join(root, name));
      return files.map(file => noteAt(join(folder, file), {folder, cwd}));
    });
};

/** The folder that Claude Code's setting names for its memory, which no reader here reads; '' for none. */
export const claudeCodeElsewhere = env => {
  const named = jsonOf(readText(join(claudeFolderOf(env), 'settings.json')))?.autoMemoryDirectory;
  return typeof named === 'string' ? named : '';
};

// Goose's Memory extension: a file a category, its entries apart by a blank line, each opening with
// its tags on a `# ` line where it has any. A note is one entry, named by its file and its text.
const ENTRY = /^(.*)#entry-([0-9a-f]{8})$/;
const entriesOf = text =>
  text
    .split(/\r?\n\r?\n/)
    .map(entry => entry.trim())
    .filter(Boolean);

const gooseNotes = (folder, place) =>
  namesIn(folder)
    .filter(name => name.endsWith('.txt'))
    .sort()
    .flatMap(name => {
      const path = join(folder, name);
      return entriesOf(readText(path)).map(entry => {
        const [first, ...rest] = entry.split(/\r?\n/);
        const body = (first.startsWith('# ') ? rest.join('\n') : entry).trim();
        return {
          ...place,
          agent: GOOSE,
          folder,
          file: `${path}#entry-${hashOf(entry).slice(0, 8)}`,
          text: entry,
          body,
          changed: mtimeOf(path),
          kind: name.slice(0, -'.txt'.length),
          about: body.split(/\r?\n/)[0],
          day: dayOfFile(path)
        };
      });
    });

/** Goose's: one folder for every project, and one in each folder its sessions worked in. */
export const gooseMemory = env => {
  const dirs = gooseRows(env, 'SELECT DISTINCT working_dir AS dir FROM sessions')
    .map(row => row.dir)
    .filter(dir => typeof dir === 'string' && dir !== '')
    .sort();
  return [
    ...gooseNotes(gooseFile('config', 'memory', env), {cwd: '', global: true}),
    ...dirs.flatMap(dir => gooseNotes(join(dir, '.goose', 'memory'), {cwd: dir}))
  ];
};

// Codex's memory, which its own consolidation writes and rewrites: each `# ` block of `MEMORY.md`, which
// names its working folder in `applies_to: cwd=`, and each `## ` section of `memory_summary.md`, for every
// project but its index.
const sectionsAt = (text, mark) => {
  const blocks = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith(mark)) blocks.push([line]);
    else blocks.at(-1)?.push(line);
  }
  return blocks.map(lines => lines.join('\n').trim());
};

const codexNotes = (folder, name, mark, place) => {
  const path = join(folder, name);
  return sectionsAt(readText(path), mark)
    .filter(block => !/^## What's in Memory/i.test(block))
    .map(block => {
      const [heading, ...rest] = block.split(/\r?\n/);
      const cwd = /applies_to:\s*cwd=([^;\r\n]+)/.exec(block)?.[1].trim() ?? '';
      return {
        ...place(cwd),
        agent: CODEX,
        folder,
        file: `${path}#entry-${hashOf(block).slice(0, 8)}`,
        text: block,
        body: rest.join('\n').trim(),
        changed: mtimeOf(path),
        kind: mark === '# ' ? 'task group' : 'summary',
        about: heading.slice(mark.length).replace(/^Task Group:\s*/, ''),
        day: dayOfFile(path)
      };
    });
};

/** Codex's: `memories/`, or `memories_v2/` in a newer home, both while it moves to the second. */
export const codexMemory = env => {
  const home = env.CODEX_HOME || join(homeFolderOf(env), '.codex');
  return ['memories', 'memories_v2'].flatMap(name => {
    const folder = join(home, name);
    return [
      ...codexNotes(folder, 'memory_summary.md', '## ', () => ({cwd: '', global: true})),
      ...codexNotes(folder, 'MEMORY.md', '# ', cwd => ({cwd}))
    ];
  });
};

// Kiro keeps its memory in a database of its own; what it documents is the export its `/memories` saves to
// Downloads, a JSON record a line, numbered anew at each export, so the newest is read.
const KIRO_EXPORT = /^kiro-memories(?:-\d+)?\.jsonl$/;

/** Kiro's: the newest export, a `Global` memory for every project, and one of a repository by Kiro's name. */
export const kiroMemory = env => {
  const folder = join(homeFolderOf(env), 'Downloads');
  const [path] = namesIn(folder)
    .filter(name => KIRO_EXPORT.test(name))
    .map(name => join(folder, name))
    .sort((a, b) => mtimeOf(b) - mtimeOf(a));
  if (path === undefined) return [];
  return readText(path)
    .split(/\r?\n/)
    .flatMap(line => {
      const record = jsonOf(line);
      if (typeof record?.id !== 'string' || typeof record.content !== 'string') return [];
      const scope = String(record.scope ?? '');
      const at = String(record.updatedAt ?? '');
      const place =
        scope === 'Global'
          ? {cwd: '', global: true}
          : {cwd: '', scope, why: `Kiro names it ${scope}: name its project`};
      return [
        {
          ...place,
          agent: KIRO,
          folder,
          // By no export's name, since each new one has another.
          file: `${join(folder, 'kiro-memories.jsonl')}#entry-${hashOf(record.id).slice(0, 8)}`,
          from: path,
          text: [`# ${record.title ?? ''}`, record.summary ?? '', '', record.content]
            .join('\n')
            .trim(),
          body: record.content.trim(),
          changed: Date.parse(at) || mtimeOf(path),
          kind: String(record.memoryType ?? '')
            .toLowerCase()
            .replaceAll('_', ' '),
          about: record.summary || record.title || record.content,
          day: DAY.exec(at)?.[0] ?? dayOfFile(path)
        }
      ];
    });
};

/** Every agent's notes on this machine. */
export const allMemory = env => [
  ...claudeCodeMemory(env),
  ...codexMemory(env),
  ...gooseMemory(env),
  ...kiroMemory(env)
];

// A file, or an entry while its agent's reader still lists it.
const isThere = (id, listed) => (ENTRY.test(id) ? listed().has(id) : existsSync(id));

const recordFile = env => join(stateDir(env), 'memory.json');

/**
 * What each note taken became, by its file, with the hash of its words then, and when the person was last
 * shown each folder's; kept while they are there, by `held`, the `allMemory` that the caller has. Each scan
 * reads every agent's memory, so a command makes one.
 */
export const readRecord = (env, held) => {
  const {notes = {}, imports = {}} = jsonOf(readText(recordFile(env))) ?? {};
  let ids = null;
  const listed = () => (ids ??= new Set((held ?? allMemory(env)).map(note => note.file)));
  const there = entries =>
    Object.fromEntries(Object.entries(entries).filter(([id]) => isThere(id, listed)));
  return {notes: there(notes), imports: there(imports)};
};

export const keepRecord = (env, {file, body}, became, held) => {
  const {notes, imports} = readRecord(env, held);
  writePrivate(
    recordFile(env),
    JSON.stringify({notes: {...notes, [file]: {...became, hash: hashOf(body)}}, imports})
  );
};

/** Records that the person was shown the notes of `folders`, and picked from them in `/pc import`. */
export const keepImports = (env, folders, at, held) => {
  const {notes, imports} = readRecord(env, held);
  const shown = Object.fromEntries(folders.map(folder => [folder, at]));
  writePrivate(recordFile(env), JSON.stringify({notes, imports: {...imports, ...shown}}));
};

/** Whether a note reads otherwise than when it was taken; an earlier version's record doesn't say. */
export const isChanged = ({body}, {hash} = {}) => hash !== undefined && hash !== hashOf(body);

export const dropRecord = (env, files, held) => {
  const {notes, imports} = readRecord(env, held);
  for (const file of files) delete notes[file];
  writePrivate(recordFile(env), JSON.stringify({notes, imports}));
};

/** Removes a note, and the lines of its folder's index that link to it; how many lines went. */
export const cutNote = ({file, folder}) => {
  rmSync(file, {force: true});
  const index = join(folder, INDEX);
  const text = readText(index);
  const lines = text.split(/\r?\n/);
  const kept = lines.filter(line => !line.includes(`(${basename(file)})`));
  if (kept.length < lines.length)
    writeFileSync(index, kept.join(text.includes('\r\n') ? '\r\n' : '\n'));
  return lines.length - kept.length;
};

const listed = new Intl.ListFormat('en');

/**
 * `/pickup`'s Upkeep line for the notes agents keep of their own for this checkout that are newer than the
 * last import, and not taken as they read now: said once, and again when more come.
 */
export const memoryUpkeep = (top, env) => {
  if (!top) return [];
  const notes = allMemory(env);
  const {notes: taken, imports} = readRecord(env, notes);
  const fresh = notes.filter(
    note =>
      !note.global &&
      isInside(note.cwd, [top]) &&
      note.changed > Date.parse(imports[note.folder] ?? '1970-01-01T00:00:00Z') &&
      taken[note.file]?.hash !== hashOf(note.body)
  );
  if (fresh.length === 0) return [];
  const agents = [...new Set(fresh.map(note => note.agent))];
  const one = agents.length === 1;
  const count = fresh.length === 1 ? '1 note' : `${fresh.length} notes`;
  const newest = Math.max(...fresh.map(note => note.changed));
  return [
    {
      text: `${listed.format(agents)} ${one ? 'keeps' : 'keep'} ${count} of ${one ? 'its' : 'their'} own for this project that ${fresh.length === 1 ? 'is' : 'are'} newer than the last \`/pc import\`, which takes them into your notes`,
      once: ['memory', fresh.length, newest].join('\t')
    }
  ];
};
