// Runs inside the test image for tools.sh: the plugin's MCP tools, which take the person's key file
// through Claude Code's headersHelper, against a stand-in MCP server in the container. The stand-in
// takes key A until its first tool call, then saves key B in the key file and refuses A, as a key
// renewed while a session runs. The session calls the tool twice: the second call shows whether
// Claude Code ran the helper again on the refusal and retried with B. Prints the stand-in's requests,
// each with the key it came with, and the session's evidence.

import http from 'node:http';
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fakeServer} from '../helpers.mjs';
import {makeSandbox, pluginTree, report, run, saveKey, session} from './setup.mjs';
import {BRIEF} from './stand-in.mjs';

const A = 'pck_firstkey00000000';
const B = 'pck_secondkey0000000';
const NAMES = {[A]: 'A', [B]: 'B'};
const TOOL = 'mcp__plugin_program-clerk_program-clerk__whoami';

let accepted = A;
let calls = 0;
const seen = [];
const answer = (res, status, body, headers = {}) => {
  res.writeHead(status, {'content-type': 'application/json', ...headers});
  res.end(body === undefined ? '' : JSON.stringify(body));
};
const mcp = http.createServer(async (req, res) => {
  let text = '';
  for await (const chunk of req) text += chunk;
  const key = (req.headers.authorization ?? '').replace(/^Bearer /, '');
  const who = NAMES[key] ?? (key ? 'another' : 'none');
  if (req.method !== 'POST') {
    seen.push(`${req.method} with ${who}: 405`);
    return answer(res, 405);
  }
  const message = JSON.parse(text || '{}');
  if (key !== accepted) {
    seen.push(`${message.method} with ${who}: 401`);
    return answer(
      res,
      401,
      {error: 'invalid_token'},
      {'www-authenticate': 'Bearer error="invalid_token"'}
    );
  }
  seen.push(`${message.method} with ${who}: 200`);
  if (message.id === undefined) return answer(res, 202);
  const reply = result => answer(res, 200, {jsonrpc: '2.0', id: message.id, result});
  if (message.method === 'initialize') {
    return reply({
      protocolVersion: message.params?.protocolVersion ?? '2025-06-18',
      capabilities: {tools: {}},
      serverInfo: {name: 'stand-in', version: '1'}
    });
  }
  if (message.method === 'tools/list') {
    return reply({
      tools: [
        {
          name: 'whoami',
          description: 'Says which key the call came with.',
          inputSchema: {type: 'object', properties: {}}
        }
      ]
    });
  }
  if (message.method === 'tools/call') {
    // The first call's answer goes out with A; the key is renewed before the next one.
    if (++calls === 1) {
      saveKey(B);
      accepted = B;
    }
    return reply({content: [{type: 'text', text: `the call came with key ${who}`}]});
  }
  return answer(res, 200, {
    jsonrpc: '2.0',
    id: message.id,
    error: {code: -32601, message: 'no such method'}
  });
});
await new Promise(resolve => mcp.listen(0, '127.0.0.1', resolve));

const tree = pluginTree(process.env.REF);
const config = join(tree, 'plugins/program-clerk/.mcp.json');
const servers = JSON.parse(readFileSync(config, 'utf8'));
servers.mcpServers['program-clerk'].url = `http://127.0.0.1:${mcp.address().port}/mcp`;
writeFileSync(config, JSON.stringify(servers, null, 2));
console.log('claude:', run('claude', ['--version']));
console.log(run('claude', ['plugin', 'marketplace', 'add', tree]));
console.log(run('claude', ['plugin', 'install', 'program-clerk@program-clerk']));
saveKey(A);

const api = await fakeServer({'GET /system/resume-brief': BRIEF});
const cwd = makeSandbox('pc-test-sandbox');
const prompt = `Call the tool ${TOOL} once, then call it a second time, and reply with both results word for word.`;
const result = await session(
  [
    '-p',
    prompt,
    '--tools',
    '',
    '--allowedTools',
    TOOL,
    '--output-format',
    'stream-json',
    '--verbose'
  ],
  {cwd, env: {PROGRAM_CLERK_URL: api.base}}
);
report('two tool calls, the key renewed between them', result, cwd);
console.log(`  the stand-in MCP server saw:\n${seen.map(line => `    ${line}`).join('\n')}`);
const second = seen.filter(line => line.startsWith('tools/call')).at(-1) ?? '';
console.log(`retried with the new key: ${second === 'tools/call with B: 200'}`);
await api.close();
mcp.close();
