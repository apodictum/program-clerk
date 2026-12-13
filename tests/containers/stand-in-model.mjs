// A stand-in for a model on the Responses API, which runs what each prompt names: `go <step>` is answered
// with the step's call, and the call's output by ending the turn. It costs nothing, and shows what a
// harness does with a call.

import http from 'node:http';

const USAGE = {
  input_tokens: 1,
  input_tokens_details: {cached_tokens: 0},
  output_tokens: 1,
  output_tokens_details: {reasoning_tokens: 0},
  total_tokens: 2
};

const eventsOf = (item, model) => {
  const at = {item_id: item.id, output_index: 0};
  const response = {
    id: `r-${item.id}`,
    object: 'response',
    model,
    status: 'in_progress',
    output: []
  };
  const done = {...response, status: 'completed', output: [item], usage: USAGE};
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
    ['response.created', {response}],
    ['response.output_item.added', {output_index: 0, item}],
    ...parts[item.type](),
    ['response.output_item.done', {output_index: 0, item}],
    ['response.completed', {response: done}]
  ];
};

const textOf = item => JSON.stringify(item.content ?? item.message ?? '');

const say = text => ({
  type: 'message',
  role: 'assistant',
  status: 'completed',
  content: [{type: 'output_text', text, annotations: []}]
});

/**
 * `steps` maps a step to its call, an item of the Responses API, or to several in a row, and `outputs`
 * gets the last one's output.
 * `isNoAnswer` says that an output means the call has to be made again.
 */
export const standInModel = async ({isNoAnswer = () => false} = {}) => {
  const steps = new Map();
  const outputs = new Map();
  const requests = [];
  let calls = 0;
  const stepOf = item =>
    [...textOf(item).matchAll(/go (\w+)/g)]
      .map(([, step]) => step)
      .findLast(step => steps.has(step));
  const next = input => {
    const at = input.findLastIndex(stepOf);
    if (at < 0) return say('ok');
    const step = stepOf(input[at]);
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
    ++calls;
    const item = {status: 'completed', ...next(asked.input ?? []), id: `i${calls}`};
    if (item.type !== 'message') item.call_id = `c${calls}`;
    res.writeHead(200, {'content-type': 'text/event-stream'});
    res.end(
      eventsOf(item, asked.model)
        .map(([type, data]) => `event: ${type}\ndata: ${JSON.stringify({type, ...data})}\n\n`)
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
