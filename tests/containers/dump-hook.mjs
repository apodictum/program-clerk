// A hook for grok.sh, kiro.sh, copilot.sh, and codex.sh: writes what the harness gave it, the payload
// on its stdin and the harness's variables, to a file of its own under ~/hook-dumps. Given a form, it
// answers with a `[pc] probe` line in that form, so the session's reply shows which forms reach the
// model; a tool call before it runs gets no line, and a refusal in the form's own shape when it names
// blocked.txt, so the reply shows which refusal took. The form `fail` exits 1 on such a call instead,
// as a handler that fails does.

import {randomUUID} from 'node:crypto';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

const [event, form] = process.argv.slice(2);
const line = `[pc] probe: ${event}, ${form}`;
const ANSWERS = {
  plain: () => `${line}\n`,
  json: () => JSON.stringify({hookSpecificOutput: {hookEventName: event, additionalContext: line}}),
  native: () => JSON.stringify({additional_context: line}),
  top: () => JSON.stringify({additionalContext: line})
};
const REFUSALS = {
  native: () => JSON.stringify({decision: 'deny', reason: `${line}: refused`}),
  top: () =>
    JSON.stringify({permissionDecision: 'deny', permissionDecisionReason: `${line}: refused`})
};

const dir = join(homedir(), 'hook-dumps');
mkdirSync(dir, {recursive: true});
const env = Object.fromEntries(
  Object.entries(process.env).filter(([name]) =>
    /^(?:GROK|CLAUDE|CURSOR|KIRO|COPILOT|CODEX|PLUGIN)_/.test(name)
  )
);
const text = readFileSync(0, 'utf8');
const record = {event, form: form ?? null, at: Date.now(), text, env};
writeFileSync(join(dir, `${record.at}-${randomUUID()}.json`), JSON.stringify(record));
if (/pretooluse$/i.test(event)) {
  if (form === 'fail' && text.includes('blocked.txt')) process.exit(1);
  if (form in REFUSALS && text.includes('blocked.txt')) process.stdout.write(REFUSALS[form]());
} else if (form) process.stdout.write(ANSWERS[form]());
