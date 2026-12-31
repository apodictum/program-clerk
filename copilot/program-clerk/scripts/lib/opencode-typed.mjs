// What a person types in OpenCode's terminal. The message a command makes holds the command's own text, so
// the glue notes the line that was typed in it, in the metadata that OpenCode keeps with a message and
// never sends to a model.

import {statSync} from 'node:fs';
import {join} from 'node:path';
import {jsonOf} from './call.mjs';
import {readText} from './common.mjs';
import {homeFolderOf} from './home-folder.mjs';

const MARK = 'program-clerk';

const fileOf = env =>
  join(
    env.XDG_STATE_HOME || join(homeFolderOf(env), '.local', 'state'),
    'opencode',
    'prompt-history.jsonl'
  );

/** The last 50 lines typed, the latest at the end; none where the terminal keeps none, as in an app. */
export const historyOf = env =>
  readText(fileOf(env))
    .split(/\r?\n/)
    .filter(Boolean)
    .map(jsonOf)
    // Version 1 names a line `input`, and version 2 `text`.
    .map(entry => String(entry?.input ?? entry?.text ?? '').trim());

/** When the terminal last kept a line, 0 for never. */
export const historyTime = env => statSync(fileOf(env), {throwIfNoEntry: false})?.mtimeMs ?? 0;

export const withLine = (metadata, typed) => ({...metadata, [MARK]: {typed}});

/** The line that made a message, undefined for one that no command did. */
export const lineIn = metadata => metadata?.[MARK]?.typed;
