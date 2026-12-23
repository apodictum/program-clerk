// A stand-in for a model on the Responses API, which runs what each prompt names: `go <step>`, or a step's
// name alone, is answered with the step's call, and the call's output by ending the turn. It costs nothing, and shows what a
// harness does with a call.

import http from 'node:http';

const USAGE = {
  input_tokens: 1,
  input_tokens_details: {cached_tokens: 0},
  output_tokens: 1,
  output_tokens_details: {reasoning_tokens: 0},
  total_tokens: 2
};

const itemEventsOf = (item, index) => {
  const at = {item_id: item.id, output_index: index};
  const parts = {
    message: () => {
      const [{text}] = item.content;
      return [
        [
          'response.content_part.added',
          {...at, content_index: 0, part: {type: 'output_text', text: '', annotations: []}}
        ],
        ['response.output_text.delta', {...at, content_index: 0, delta: text}],
        ['response.output_text.done', {...at, content_index: 0, text}]
      ];
    },
    function_call: () => [
      ['response.function_call_arguments.delta', {...at, delta: item.arguments}],
      ['response.function_call_arguments.done', {...at, arguments: item.arguments}]
    ],
    custom_tool_call: () => [
      ['response.custom_tool_call_input.delta', {...at, delta: item.input}],
      ['response.custom_tool_call_input.done', {...at, input: item.input}]
    ]
  };
  return [
    ['response.output_item.added', {output_index: index, item}],
    ...parts[item.type](),
    ['response.output_item.done', {output_index: index, item}]
  ];
};

const eventsOf = (items, model) => {
  const response = {
    id: `r-${items[0].id}`,
    object: 'response',
    model,
    status: 'in_progress',
    output: []
  };
  return [
    ['response.created', {response}],
    ...items.flatMap(itemEventsOf),
    [
      'response.completed',
      {response: {...response, status: 'completed', output: items, usage: USAGE}}
    ]
  ];
};

const textOf = item => JSON.stringify(item.content ?? item.message ?? '');

/** A tool's output, which a harness can send as text or as parts. */
export const plainOf = output =>
  Array.isArray(output) ? output.map(part => part?.text ?? '').join('\n') : String(output ?? '');

const say = text => ({
  type: 'message',
  role: 'assistant',
  status: 'completed',
  content: [{type: 'output_text', text, annotations: []}]
});

/**
 * An agent whose next call hangs on the answers before it: `script` is a generator that yields a call, for
 * its output, or a list of them to make at once, for theirs, or `{idle: n}`, to end the turn until `n` of
 * the agents it started in the background are done. What it returns ends its work. It runs again from the
 * start at each request, so it must do the same for the same answers.
 */
export const scripted = script => items => {
  const outputs = new Map(
    items
      .filter(({type}) => /_call_output$/.test(type))
      .map(({call_id: id, output}) => [id, plainOf(output)])
  );
  const answers = items
    .filter(({type}) => /_call$/.test(type))
    .map(({call_id: id}) => outputs.get(id) ?? '');
  const idle = items.flatMap(
    item => textOf(item).match(/<background-result kind=\\"subagent/g) ?? []
  );
  const run = script();
  let used = 0;
  for (let next = run.next(); ;) {
    const {value, done} = next;
    if (done) return {ends: value};
    if (value.idle !== undefined) {
      if (idle.length < value.idle) return {items: [say('waiting')]};
      next = run.next();
      continue;
    }
    if (used === answers.length) return {items: [value].flat()};
    if (!Array.isArray(value)) {
      next = run.next(answers[used++]);
      continue;
    }
    const from = used;
    used += value.length;
    next = run.next(answers.slice(from, used));
  }
};

// grok's own review of a command, sent before it runs, which no step of a prompt it quotes should answer.
const ALLOWED = JSON.stringify({thinking: 'a script', shouldBlock: false, reason: 'a script'});
const isReview = ({text}) => text?.format?.schema?.properties?.shouldBlock !== undefined;

/**
 * `steps` maps a step to its call, an item of the Responses API, or to several in a row, or to a `scripted`
 * agent, and `outputs` gets the last one's output, or what that agent ends with.
 * `isNoAnswer` says that an output means the call has to be made again.
 */
export const standInModel = async ({isNoAnswer = () => false} = {}) => {
  const steps = new Map();
  const outputs = new Map();
  const requests = [];
  let calls = 0;
  const stepOf = item =>
    [...textOf(item).matchAll(/go (\w+)|"text":"(?:<user_query>\\n)?(\w+)(?:\\n<\/user_query>)?"/g)]
      .map(([, step, alone]) => step ?? alone)
      .findLast(step => steps.has(step));
  const next = input => {
    const at = input.findLastIndex(stepOf);
    if (at < 0) return say('ok');
    const step = stepOf(input[at]);
    if (typeof steps.get(step) === 'function') {
      const {items, ends} = steps.get(step)(input.slice(at));
      if (items) return items;
      outputs.set(step, ends);
      return say(ends);
    }
    const calls = [steps.get(step)].flat();
    const answers = input
      .slice(at + 1)
      .filter(
        ({type, output}) => /_call_output$/.test(type) && !isNoAnswer(JSON.stringify(output))
      );
    if (answers.length < calls.length) return calls[answers.length];
    outputs.set(step, answers.at(-1).output);
    return say(`finished ${step}`);
  };
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.method !== 'POST') {
      res.end('{"object":"list","data":[],"models":[]}');
      return;
    }
    const asked = JSON.parse(body);
    requests.push(asked);
    const items = [isReview(asked) ? say(ALLOWED) : next(asked.input ?? [])].flat().map(item => {
      ++calls;
      const own = {status: 'completed', ...item, id: `i${calls}`};
      return item.type === 'message' ? own : {...own, call_id: `c${calls}`};
    });
    res.writeHead(200, {'content-type': 'text/event-stream'});
    res.end(
      eventsOf(items, asked.model)
        .map(
          ([type, data], i) =>
            `event: ${type}\ndata: ${JSON.stringify({type, sequence_number: i, ...data})}\n\n`
        )
        .join('')
    );
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    base: `http://127.0.0.1:${server.address().port}/v1`,
    steps,
    outputs,
    requests,
    close: () => {
      server.closeAllConnections();
      server.close();
    }
  };
};
