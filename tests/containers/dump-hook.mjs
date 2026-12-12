// The other harnesses' probes run this as a hook: it keeps the payload and the harness's variables
// in a file of its own under ~/hook-dumps. Given a form, it answers with a `[pc] probe` line in
// that form, so the session's reply shows which forms reach the model. `claude:SessionStart` tags
// the line with its recorder. Before a tool call it refuses blocked.txt in the form's own shape;
// `fail` exits 1 there instead, and `exit2` refuses refused.txt by exit 2.

import {randomUUID} from 'node:crypto';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

const [event, form] = process.argv.slice(2);
const name = event.split(':').at(-1);
const line = `[pc] probe: ${event}, ${form}`;
const ANSWERS = {
  plain: () => `${line}\n`,
  json: () => JSON.stringify({hookSpecificOutput: {hookEventName: name, additionalContext: line}}),
  native: () => JSON.stringify({additional_context: line}),
  top: () => JSON.stringify({additionalContext: line})
};
const REFUSALS = {
  native: () => JSON.stringify({decision: 'deny', reason: `${line}: refused`}),
  top: () =>
    JSON.stringify({permissionDecision: 'deny', permissionDecisionReason: `${line}: refused`}),
  block: () => JSON.stringify({decision: 'block', reason: `${line}: refused`})
};

const dir = join(homedir(), 'hook-dumps');
mkdirSync(dir, {recursive: true});
const env = Object.fromEntries(
  Object.entries(process.env).filter(([variable]) =>
    /^(?:GROK|CLAUDE|CURSOR|KIRO|COPILOT|CODEX|DEVIN|PLUGIN)_/.test(variable)
  )
);
const text = readFileSync(0, 'utf8');
const record = {event, form: form ?? null, at: Date.now(), text, env};
writeFileSync(join(dir, `${record.at}-${randomUUID()}.json`), JSON.stringify(record));
if (/pretooluse$/i.test(name)) {
  if (form === 'fail' && text.includes('blocked.txt')) process.exit(1);
  if (form === 'exit2' && text.includes('refused.txt')) {
    process.stderr.write(`${line}: refused\n`);
    process.exit(2);
  }
  if (form in REFUSALS && text.includes('blocked.txt')) process.stdout.write(REFUSALS[form]());
} else if (form) process.stdout.write(ANSWERS[form]());
