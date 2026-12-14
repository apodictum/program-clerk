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

/** `steps` maps a step to its call, `{name, args}`, or to several, and `outputs` gets the last one's answer. */
export const standInGemini = async () => {
  const steps = new Map();
  const outputs = new Map();
  const requests = [];
  const stepOf = content =>
    content.role === 'user'
      ? [...textOf(content).matchAll(/go (\w+)/g)]
          .map(([, step]) => step)
          .findLast(step => steps.has(step))
      : undefined;
  const next = contents => {
    const at = contents.findLastIndex(stepOf);
    if (at < 0) return {text: 'ok'};
    const step = stepOf(contents[at]);
    const calls = [steps.get(step)].flat();
    const answers = contents
      .slice(at)
      .flatMap(({parts = []}) => parts)
      .filter(part => part.functionResponse);
    if (answers.length < calls.length) return {functionCall: calls[answers.length]};
    outputs.set(step, answers.at(-1).functionResponse.response?.output ?? '');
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
