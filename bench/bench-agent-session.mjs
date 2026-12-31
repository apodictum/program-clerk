import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {hasText} from '../plugins/program-clerk/scripts/lib/copilot-home.mjs';

// A Copilot session's log of megabytes of tool results, whose last rows are of the agent at work: what each
// hook of that agent's calls searches for the session it works for.
const AGENT = 'ce733711-d601-45ae-9acb-d497001d0f10';
const RESULT = JSON.stringify({
  type: 'tool.execution_complete',
  data: {result: {content: 'The é in a line of a file that a tool read. '.repeat(90)}}
});
const PART = `${RESULT}\n`.repeat(256);

export const params = [4, 8, 16, 32, 64];

export default megabytes => {
  const folder = mkdtempSync(join(tmpdir(), 'pc-bench-'));
  process.on('exit', () => rmSync(folder, {recursive: true, force: true}));
  const file = join(folder, 'events.jsonl');
  const parts = Math.ceil((megabytes * 1024 * 1024) / Buffer.byteLength(PART));
  const last = JSON.stringify({type: 'assistant.turn_start', data: {}, agentId: AGENT});
  writeFileSync(file, `${PART.repeat(parts)}${last}\n${RESULT}\n`);
  return {
    'the session of an agent at work': n => {
      let found = 0;
      for (let i = 0; i < n; ++i) found += hasText(file, `"${AGENT}"`) ? 1 : 0;
      return found;
    }
  };
};
