// Saves a file's text as a note, so that no model retypes it.

import {readFileSync} from 'node:fs';
import {asksHelp, commandOf} from './args.mjs';
import {topOf} from './checkout.mjs';
import {removeSpent} from './common.mjs';
import {jsonOf, keyedConnection, refusalOf, request} from './http.mjs';
import {namedProject} from './project.mjs';
import {isInAgentFolder} from './sandbox.mjs';

export const USAGE = `usage:
  notes.mjs put <path> --file FILE --title TITLE --type TYPE [--summary TEXT]
  notes.mjs put <path> --file FILE --etag ETAG [--title TITLE] [--type TYPE] [--summary TEXT]
The first saves the file's text as a new note. The second puts it in place of the body of a note that is there, with the etag read_file gave.`;

const COMMANDS = {
  put: {words: 1, values: ['file', 'title', 'type', 'summary', 'etag']}
};

const isNotePath = path =>
  path.endsWith('.md') && path.split('/').every(part => part && part !== '.' && part !== '..');

const FRONTMATTER = /^---[ \t]*\r?\n[\w-]+[ \t]*:[\s\S]*?\n---[ \t]*(?:\r?\n|$)/;

const textOf = file => {
  const bytes = readFileSync(file);
  let text;
  try {
    text = new TextDecoder('utf-8', {fatal: true}).decode(bytes);
  } catch (cause) {
    throw new TypeError(`nothing written: ${file} is not UTF-8 text`, {cause});
  }
  if (!text.trim()) throw new TypeError(`nothing written: ${file} is empty`);
  if (FRONTMATTER.test(text))
    throw new TypeError(
      `nothing written: ${file} starts with frontmatter, and the note gets its own. Save a copy without that block, made with a command, and give what it says as options.`
    );
  return text;
};

export const run = async (
  argv,
  {env = process.env, cwd = process.cwd(), out = line => console.log(line)} = {}
) => {
  if (asksHelp(argv)) return out(USAGE);
  const {opts} = commandOf(argv, COMMANDS, USAGE);
  const [path] = opts._;
  const {file, title, type, summary, etag} = opts;
  if (!path || !file) throw new TypeError(USAGE);
  if (!isNotePath(path))
    throw new RangeError(
      `a note's path runs from the account's root and ends in .md, got: ${path}`
    );
  if (!etag && !(title && type))
    throw new TypeError(`a new note needs --title and --type\n${USAGE}`);
  const body = textOf(file);
  const conn = keyedConnection(env);
  const api = (route, o = {}) => request(conn, route, {...o, env});
  const [folder, project, ...rest] = path.split('/');
  if (folder === 'projects' && rest.length)
    await namedProject(conn, project, {
      top: topOf(cwd),
      ask: api,
      writes: true,
      starts: false,
      env
    });
  const route = `/notes/${path.split('/').map(encodeURIComponent).join('/')}`;
  // The server has no condition for a write that only creates.
  if (!etag) {
    const held = await api(route);
    if (held === null) throw new Error(`nothing written: no answer for ${path}`);
    if (held.status === 200)
      throw new Error(
        `nothing written: ${path} is there already. Add to it with append, or replace its body: read it with read_file and includeEtag, and pass --etag.`
      );
    if (held.status !== 404) throw refusalOf(held, `nothing written: ${path}`);
  }
  const answer = await api(route, {
    method: 'PUT',
    body: {
      frontmatter: {
        ...(title && {title}),
        ...(type && {type}),
        ...(!etag && {status: 'active'}),
        ...(summary && {agent: {summary}})
      },
      body
    },
    ...(etag && {headers: {'if-match': `"${etag.replaceAll('"', '')}"`}})
  });
  if (answer === null)
    throw new Error(`no answer: ${path} may be written or not, so read it before you try again`);
  if (answer.status >= 300) throw refusalOf(answer, `nothing written: ${path}`);
  // Any other file is the person's.
  if (isInAgentFolder(file)) removeSpent(file);
  const said = jsonOf(answer.text) ?? {etag: answer.headers.get('etag')};
  return out(JSON.stringify({path, ...said}, null, 2));
};
