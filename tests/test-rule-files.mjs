// The files of rules that an agent loads in a checkout, as `/pc import`, `/pc reflect`, and `/pc rules` list
// them.

import {mkdirSync, symlinkSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import test from 'tape-six';
import {harnessOf} from '../plugins/program-clerk/scripts/lib/harness.mjs';
import {sessions as claudeCode} from '../plugins/program-clerk/scripts/lib/sessions/claude-code.mjs';
import {ownFilesOf} from '../plugins/program-clerk/scripts/lib/sessions/index.mjs';
import {markdownIn} from '../plugins/program-clerk/scripts/lib/sessions/markdown-in.mjs';
import {removeAll, scratch} from './helpers.mjs';

const put = (file, text = 'x\n') => {
  mkdirSync(dirname(file), {recursive: true});
  writeFileSync(file, text);
};

test("Claude Code: both rules folders whole, but for the plugin's own", t => {
  const home = scratch();
  const top = join(home, 'shop');
  const env = {CLAUDE_CONFIG_DIR: join(home, 'claude')};
  try {
    for (const file of ['b.md', 'web/a.md', 'notes.txt', 'program-clerk/me.md'])
      put(join(home, 'claude', 'rules', file), `${file}\n`);
    for (const file of ['own.md', 'program-clerk/x.md']) put(join(top, '.claude', 'rules', file));
    t.deepEqual(
      claudeCode.ruleFiles(top, env).map(([name]) => name),
      [
        ...['~/.claude/CLAUDE.md', '~/.claude/rules/b.md', '~/.claude/rules/web/a.md'],
        ...['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md'],
        ...['.claude/rules/own.md', '.claude/rules/program-clerk/x.md']
      ]
    );
    t.deepEqual(
      ownFilesOf(harnessOf(['--harness=claude-code'], env), env).map(({file}) => file),
      ['~/.claude/rules/b.md', '~/.claude/rules/web/a.md']
    );
  } finally {
    removeAll(home);
  }
});

test('a folder of rules: a linked one is read, once, and a missing one holds none', t => {
  const home = scratch();
  const names = more => markdownIn(join(home, 'rules'), '~/', more).map(([name]) => name);
  try {
    t.deepEqual(names({deep: true}), []);
    put(join(home, 'rules', 'z.md'));
    put(join(home, 'rules', 'in', 'a.md'));
    put(join(home, 'rules', 'c.mdc'));
    put(join(home, 'shared', 's.md'));
    t.deepEqual(names(), ['~/z.md'], 'no subfolder');
    t.deepEqual(names({ends: ['.md', '.mdc']}), ['~/c.mdc', '~/z.md']);
    t.deepEqual(names({deep: true}), ['~/in/a.md', '~/z.md']);
    if (process.platform !== 'win32') {
      symlinkSync(join(home, 'shared'), join(home, 'rules', 'linked'));
      symlinkSync(join(home, 'rules'), join(home, 'rules', 'in', 'loop'));
      symlinkSync(join(home, 'shared', 's.md'), join(home, 'rules', 'one.md'));
      t.deepEqual(names({deep: true}), ['~/in/a.md', '~/linked/s.md', '~/one.md', '~/z.md']);
    }
  } finally {
    removeAll(home);
  }
});
