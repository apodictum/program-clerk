// The edit gate sees the files a patch names only through its headers, so each agent's reader takes every
// form the agents' own parsers take: Codex's trims a header, and so does Copilot's, which ends a line at
// a bare carriage return too.

import {resolve} from 'node:path';
import test from 'tape-six';
import {harnessOf} from '../plugins/program-clerk/scripts/lib/harness.mjs';
import {patchTargets} from '../plugins/program-clerk/scripts/lib/opencode.mjs';

const cwd = resolve('/w');
const targetsOf = (harness, payload) =>
  harnessOf([`--harness=${harness}`]).payload(payload).editTargets;
const READERS = {
  copilot: patch => targetsOf('copilot', {cwd, toolName: 'apply_patch', toolArgs: patch}),
  codex: patch => targetsOf('codex', {cwd, tool_name: 'apply_patch', tool_input: {command: patch}}),
  devin: patch => targetsOf('devin', {cwd, tool_name: 'apply_patch', tool_input: {patch}}),
  opencode: patch => patchTargets(patch, cwd.replace(/\\/g, '/'))
};
const inCwd = names => names.map(name => resolve(cwd, name).replace(/\\/g, '/'));
const unix = paths => paths.map(path => path.replace(/\\/g, '/'));

const START = '*** Begin Patch\n*** Add File: a.txt\n+a';
const END = '*** End Patch';

test("every file a patch names, in each agent's reader", t => {
  for (const [agent, read] of Object.entries(READERS)) {
    for (const [what, patch, names] of [
      [
        'each kind of header',
        `${START}\n*** Update File: b.txt\n*** Move to: c/d.txt\n@@\n-a\n+b\n*** Delete File: e.txt\n${END}`,
        ['a.txt', 'b.txt', 'c/d.txt', 'e.txt']
      ],
      [
        'CRLF line ends',
        `${START}\n*** Add File: b.txt\n+b\n${END}`.replaceAll('\n', '\r\n'),
        ['a.txt', 'b.txt']
      ],
      ...['  ', '\t', ' ', '﻿', '\v', '\f', ' ', '\u0085'].map(indent => [
        `a header after ${JSON.stringify(indent)}`,
        `${START}\n${indent}*** Add File: b.txt\n+b\n${END}`,
        ['a.txt', 'b.txt']
      ]),
      [
        'one after a bare carriage return',
        `${START}\r*** Add File: b.txt\r+b\n${END}`,
        ['a.txt', 'b.txt']
      ],
      [
        'one whose name has a line separator',
        `${START}\n*** Add File: b .txt\n+b\n${END}`,
        ['a.txt', 'b .txt']
      ],
      [
        'lines that are content',
        `${START}\n+*** Add File: b.txt\n+ *** Delete File: c.txt\n${END}`,
        ['a.txt']
      ]
    ])
      t.deepEqual(unix(read(patch)), inCwd(names), `${agent}: ${what}`);
    t.deepEqual(read(undefined), [], `${agent}: no patch`);
  }
});
