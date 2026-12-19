// A stand-in for a model on Anthropic's Messages API, as `stand-in-model.mjs` is on the Responses API: `go
// <step>` is answered with the step's calls, one after another, and then by ending the turn. It costs
// nothing, and Claude Code reaches it with a made-up token and no sign-in.

import http from 'node:http';

const USAGE = {input_tokens: 1, output_tokens: 1};

const blocksOf = ({content}) =>
  Array.isArray(content) ? content : [{type: 'text', text: content}];
const plainOf = content =>
  Array.isArray(content) ? content.map(part => part?.text ?? '').join('\n') : String(content ?? '');

const streamOf = (message, block) => {
  const {type, text, input, ...rest} = block;
  const isText = type === 'text';
  const start = isText ? {type, text: ''} : {type, ...rest, input: {}};
  const delta = isText
    ? {type: 'text_delta', text}
    : {type: 'input_json_delta', partial_json: JSON.stringify(input)};
  return [
    ['message_start', {message: {...message, content: [], stop_reason: null}}],
    ['content_block_start', {index: 0, content_block: start}],
    ['content_block_delta', {index: 0, delta}],
    ['content_block_stop', {index: 0}],
    [
      'message_delta',
      {delta: {stop_reason: message.stop_reason, stop_sequence: null}, usage: {output_tokens: 1}}
    ],
    ['message_stop', {}]
  ]
    .map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify({type: name, ...data})}\n\n`)
    .join('');
};

/**
 * `steps` maps a step to its call, `{name, input}`, or to several in a row, and `outputs` gets the last
 * one's answer, a refusal too.
 */
export const standInClaude = async () => {
  const steps = new Map();
  const outputs = new Map();
  const requests = [];
  let calls = 0;
  const stepOf = message =>
    message.role === 'user'
      ? blocksOf(message)
          .filter(({type}) => type === 'text')
          .flatMap(({text}) => [...text.matchAll(/\bgo (\w+)/g)].map(([, step]) => step))
          .findLast(step => steps.has(step))
      : undefined;
  const next = ({messages = [], tools = []}) => {
    const at = messages.findLastIndex(stepOf);
    // A request with no tools is the harness's own, such as the one for a session's title.
    if (at < 0 || tools.length === 0) return {type: 'text', text: 'ok'};
    const step = stepOf(messages[at]);
    const wanted = [steps.get(step)].flat();
    const answers = messages
      .slice(at + 1)
      .flatMap(blocksOf)
      .filter(({type}) => type === 'tool_result');
    if (answers.length < wanted.length)
      return {type: 'tool_use', id: `toolu_${++calls}`, ...wanted[answers.length]};
    outputs.set(step, plainOf(answers.at(-1).content));
    return {type: 'text', text: `finished ${step}`};
  };
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const path = req.url.split('?')[0];
    if (req.method !== 'POST' || !path.endsWith('/messages')) {
      res.writeHead(200, {'content-type': 'application/json'});
      res.end(path.endsWith('/count_tokens') ? '{"input_tokens":1}' : '{"data":[]}');
      return;
    }
    const asked = JSON.parse(body);
    requests.push(asked);
    const block = next(asked);
    const message = {
      ...{id: `msg_${requests.length}`, type: 'message', role: 'assistant', model: asked.model},
      ...{content: [block], stop_reason: block.type === 'tool_use' ? 'tool_use' : 'end_turn'},
      ...{stop_sequence: null, usage: USAGE}
    };
    res.writeHead(200, {
      'content-type': asked.stream ? 'text/event-stream' : 'application/json'
    });
    res.end(asked.stream ? streamOf(message, block) : JSON.stringify(message));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    steps,
    outputs,
    requests,
    env: {
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`,
      ANTHROPIC_AUTH_TOKEN: 'made-up',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1'
    },
    close: () => {
      server.closeAllConnections();
      server.close();
    }
  };
};
