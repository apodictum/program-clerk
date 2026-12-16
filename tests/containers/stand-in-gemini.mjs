// A stand-in for a model on the Gemini API, as `stand-in-model.mjs` is on the Responses API: `go <step>` is
// answered with the step's calls, one after another, and then by ending the turn. It costs nothing, and
// Antigravity reaches it with a made-up key and no sign-in.

import http from 'node:http';
import {mkdirSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

const USAGE = {promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2};
const LABEL = 'Stand-in';

const textOf = ({parts = []}) => parts.map(part => part.text ?? '').join('\n');

/**
 * `steps` maps a step to its call, `{name, args}`, or to several, the last of which can be `{text}`, what
 * it ends the turn by saying, or to a `scripted` agent. `outputs` gets the last one's answer, or that
 * text.
 */
export const standInGemini = async () => {
  const steps = new Map();
  const outputs = new Map();
  const requests = [];
  const stepOf = content =>
    content.role === 'user'
      ? [...textOf(content).matchAll(/go (\w+)|<USER_REQUEST>\s*(\w+)\s*</g)]
          .map(([, step, alone]) => step ?? alone)
          .findLast(step => steps.has(step))
      : undefined;
  const next = contents => {
    const at = contents.findLastIndex(stepOf);
    if (at < 0) return {text: 'ok'};
    const step = stepOf(contents[at]);
    if (typeof steps.get(step) === 'function') return steps.get(step)(contents.slice(at), step);
    const calls = [steps.get(step)].flat();
    const answers = contents
      .slice(at)
      .flatMap(({parts = []}) => parts)
      .filter(part => part.functionResponse);
    if (answers.length < calls.length) {
      const call = calls[answers.length];
      if (call.text === undefined) return {functionCall: call};
      outputs.set(step, call.text);
      return call;
    }
    // A refused call comes back as an error.
    const {output, error = ''} = answers.at(-1).functionResponse.response ?? {};
    outputs.set(step, output ?? error);
    return {text: `finished ${step}`};
  };
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    if (!req.url.includes('enerateContent')) {
      res.end('{"totalTokens":1}');
      return;
    }
    const asked = JSON.parse(body);
    requests.push(asked);
    const content = {role: 'model', parts: [next(asked.contents ?? [])]};
    const answer = {candidates: [{content, finishReason: 'STOP', index: 0}], usageMetadata: USAGE};
    res.writeHead(200, {'content-type': 'text/event-stream'});
    res.end(`data: ${JSON.stringify(answer)}\r\n\r\n`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    steps,
    outputs,
    requests,
    env: {
      GEMINI_API_KEY: 'made-up',
      GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${server.address().port}`
    },
    flags: ['--model', LABEL],
    close: () => {
      server.closeAllConnections();
      server.close();
    }
  };
};

const IN_BACKGROUND = /running as a background task with task id: (\S+)/;

// A command that outlasts the wait answers in a message of its own.
const answerIn = (part, said) => {
  const output = String(part.functionResponse.response?.output ?? '');
  const task = IN_BACKGROUND.exec(output)?.[1];
  if (task === undefined) return output;
  return said.find(text => text.includes(`Task id "${task}" finished with result`)) ?? null;
};

/**
 * An agent whose next call hangs on the answers before it: `script` is a generator that yields a call, for
 * its output, or `{idle: n}`, to end the turn until `n` of the agents it started are done. What it returns
 * ends its work. It runs again from the start at each request, so it must do the same for the same answers.
 */
export const scripted = script => contents => {
  const parts = contents.flatMap(({parts = []}) => parts);
  const answers = parts.filter(part => part.functionResponse);
  const said = parts.map(part => part.text ?? '');
  const idle = said.filter(text => /Subagent \S+ has gone idle/.test(text));
  const run = script();
  let used = 0;
  for (let next = run.next(); ;) {
    if (next.done) return {text: next.value};
    if (next.value.idle !== undefined) {
      if (idle.length < next.value.idle) return {text: 'waiting'};
      next = run.next();
      continue;
    }
    if (used === answers.length) return {functionCall: next.value};
    const output = answerIn(answers[used++], said);
    if (output === null) return {text: 'waiting'};
    next = run.next(output);
  }
};

/** Antigravity's settings for the stand-in and `more`, past its first-run screens, in the folder `cwd`. */
export const settleAgy = (cwd, more) => {
  const home = join(homedir(), '.gemini', 'antigravity-cli');
  mkdirSync(join(home, 'cache'), {recursive: true});
  writeFileSync(
    join(home, 'cache', 'onboarding.json'),
    JSON.stringify({onboardingComplete: true, consumerOnboardingComplete: true})
  );
  const model = {
    modelName: 'gemini-api://generativelanguage.googleapis.com/v1beta/models/stand-in',
    label: LABEL
  };
  writeFileSync(
    join(home, 'settings.json'),
    JSON.stringify({
      modelProvider: 'gemini',
      customModelsConfig: {customModels: {model}},
      trustedWorkspaces: [cwd],
      ...more
    })
  );
};
