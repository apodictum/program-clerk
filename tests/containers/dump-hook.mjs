// A hook for grok.sh and kiro.sh: writes what the harness gave it, the payload on its stdin and the
// harness's variables, to a file of its own under ~/hook-dumps. Given a form, it answers with a
// `[pc] probe` line in that form, so the session's reply shows which forms reach the model.

import {randomUUID} from 'node:crypto';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

const [event, form] = process.argv.slice(2);
const line = `[pc] probe: ${event}, ${form}`;
const ANSWERS = {
  plain: () => `${line}\n`,
  json: () => JSON.stringify({hookSpecificOutput: {hookEventName: event, additionalContext: line}}),
  native: () => JSON.stringify({additional_context: line})
};

const dir = join(homedir(), 'hook-dumps');
mkdirSync(dir, {recursive: true});
const env = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => /^(?:GROK|CLAUDE|CURSOR|KIRO|PLUGIN)_/.test(name))
);
const record = {event, form: form ?? null, at: Date.now(), text: readFileSync(0, 'utf8'), env};
writeFileSync(join(dir, `${record.at}-${randomUUID()}.json`), JSON.stringify(record));
if (form) process.stdout.write(ANSWERS[form]());
