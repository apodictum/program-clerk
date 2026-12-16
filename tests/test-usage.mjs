import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'tape-six';
import {usageSince} from '../plugins/program-clerk/scripts/lib/sessions/claude-code.mjs';
import {removeAll, scratch} from './helpers.mjs';

const SESSION = '5eed5eed-0000-4000-8000-000000000002';
const SINCE = '2026-12-04T10:00:00.000Z';

const call = (id, at, model, [input, write, read, output], iterations = []) =>
  JSON.stringify({
    type: 'assistant',
    timestamp: at,
    message: {
      id,
      model,
      usage: {
        input_tokens: input,
        cache_creation_input_tokens: write,
        cache_read_input_tokens: read,
        output_tokens: output,
        iterations
      }
    }
  });

const advised = {
  type: 'advisorMessage',
  model: 'big',
  input_tokens: 900,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
  output_tokens: 9
};

const transcripts = rows => {
  const dir = scratch();
  const project = join(dir, 'projects', '-home-me-app');
  mkdirSync(join(dir, 'projects', '-another'), {recursive: true});
  mkdirSync(join(project, SESSION, 'subagents'), {recursive: true});
  for (const [name, lines] of Object.entries(rows))
    writeFileSync(join(project, name), lines.join('\n') + '\n');
  return {dir, env: {CLAUDE_CONFIG_DIR: dir, CLAUDE_CODE_SESSION_ID: SESSION}};
};

test('usage since a time: the session, the agents, and the advisor apart, by model', t => {
  const {dir, env} = transcripts({
    [`${SESSION}.jsonl`]: [
      call('m0', '2026-12-04T09:59:59.000Z', 'large', [1, 1, 1, 1]),
      JSON.stringify({type: 'user', timestamp: '2026-12-04T10:00:01.000Z', message: {}}),
      call('m1', '2026-12-04T10:00:02.000Z', 'large', [2, 10, 100, 5]),
      call('m1', '2026-12-04T10:00:03.000Z', 'large', [2, 10, 100, 7]),
      call('m2', '2026-12-04T10:00:04.000Z', 'large', [3, 20, 200, 8], [{type: 'message'}, advised])
    ],
    [`${SESSION}/subagents/agent-a.jsonl`]: [
      call('a1', '2026-12-04T10:01:00.000Z', 'small', [1, 2, 3, 4]),
      call('a2', '2026-12-04T10:01:01.000Z', 'small', [1, 2, 3, 4])
    ],
    [`${SESSION}/subagents/agent-b.jsonl`]: [
      call('b1', '2026-12-04T10:01:00.000Z', 'small', [1, 2, 3, 4])
    ],
    // A tool called from a `REPL` script leaves a row of its own, on no model.
    [`${SESSION}/subagents/agent-lead.jsonl`]: [
      call('a1', '2026-12-04T10:01:00.000Z', '<synthetic>', [0, 0, 0, 0])
    ],
    [`${SESSION}/subagents/agent-old.jsonl`]: [
      call('c1', '2026-12-04T09:00:00.000Z', 'small', [1, 2, 3, 4])
    ],
    [`${SESSION}/subagents/agent-a.meta.json`]: ['{}']
  });
  try {
    t.deepEqual(usageSince(SINCE, env), [
      {
        who: 'session',
        model: 'large',
        calls: 2,
        input: 335,
        cacheWrite: 30,
        cacheRead: 300,
        output: 15
      },
      {
        who: 'advisor',
        model: 'big',
        calls: 1,
        input: 900,
        cacheWrite: 0,
        cacheRead: 0,
        output: 9
      },
      {
        who: 'agents',
        model: 'small',
        agents: 2,
        calls: 3,
        input: 18,
        cacheWrite: 6,
        cacheRead: 9,
        output: 12
      }
    ]);
  } finally {
    removeAll(dir);
  }
});

test('with no transcript to read, the usage is null, never zero', t => {
  const {dir, env} = transcripts({});
  try {
    t.equal(usageSince(SINCE, env), null, 'no transcript of this session');
    t.equal(usageSince(SINCE, {CLAUDE_CONFIG_DIR: join(dir, 'none')}), null, 'no session named');
    t.equal(
      usageSince(SINCE, {CLAUDE_CONFIG_DIR: join(dir, 'none'), CLAUDE_CODE_SESSION_ID: SESSION}),
      null,
      'no transcripts folder'
    );
  } finally {
    removeAll(dir);
  }
});
