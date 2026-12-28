// What the stages on a stand-in model share: Antigravity with the plugin under test and a made-up key,
// past its first-run screens, driven in its terminal interface, with each question it puts counted.

import {existsSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {fakeServer} from '../fake-server.mjs';
import {makeSandbox, pluginTree, run, saveKey, session} from './setup.mjs';
import {settleAgy, standInGemini} from './stand-in-gemini.mjs';
import {terminal} from './terminal.mjs';

const PLUGIN = join(homedir(), '.gemini', 'config', 'plugins', 'program-clerk');
/** Where the plugin keeps the person's Yes. */
export const ANSWER = join(homedir(), '.local', 'state', 'program-clerk', 'antigravity-allowed-2');
const CAP_MS = 45_000;

const QUESTION = /> 1\. Yes/;
const OURS = /Let Program Clerk's scripts run/;
const WAITING = /needs approval/;

/** Its terminal sandbox on, as a personal account starts. */
export const BOXED = {enableTerminalSandbox: true, toolPermission: 'proceed-in-sandbox'};

export const shell = (command, more) => ({
  name: 'run_command',
  args: {CommandLine: command, WaitMsBeforeAsync: 10_000, toolSummary: 'Stage step', ...more}
});
export const scriptAt = name => `node "${join(PLUGIN, 'scripts', `${name}.mjs`)}"`;
export const accountTool = (name, ServerName = 'program-clerk_program-clerk') => ({
  name: 'call_mcp_tool',
  args: {ServerName, ToolName: name, Arguments: {}}
});
export const helper = prompt => ({
  name: 'invoke_subagent',
  args: {TypeName: 'self', Role: 'Stage helper', Prompt: prompt, Workspace: 'inherit'}
});

/** `server`: a stand-in for the account's tools, which no session has without it. */
export const agyStage = async (project, routes, {server} = {}) => {
  const tree = join(pluginTree(process.env.REF), 'plugins', 'program-clerk');
  // Its sign-in has no place here.
  const mcpServers = server ? {'program-clerk': server} : {};
  writeFileSync(join(tree, 'mcp_config.json'), JSON.stringify({mcpServers}));
  console.log('agy:', run('agy', ['--version']));
  console.log(run('agy', ['plugin', 'install', tree]));
  saveKey('fake-key');
  const cwd = makeSandbox(project);
  const api = await fakeServer(routes);
  const model = await standInGemini();
  const env = {
    ...model.env,
    PROGRAM_CLERK_URL: api.base,
    TERM: 'xterm-256color',
    LANG: 'C.UTF-8'
  };
  const tui = terminal();
  let failed = 0;

  return {
    cwd,
    api,
    model,
    tui,
    check: (ok, what, seen = '') => {
      if (!ok) ++failed;
      console.log(`  ${ok ? 'ok' : 'NOT OK'}: ${what}${ok || !seen ? '' : `\n${seen}`}`);
    },
    open: async (more = BOXED, flags = [], at = tui) => {
      settleAgy(cwd, more);
      at.start(['agy', ...model.flags, ...flags], {cwd, env});
      await sleep(10_000);
    },
    /** Runs a step in the terminal; answers each question with `key`, and says which were ours. */
    go: async (
      step,
      {key = 'Enter', until = step, cap = CAP_MS, isDone, typed = `go ${step}`} = {}
    ) => {
      const ends = [until].flat();
      for (const end of ends) model.outputs.delete(end);
      const isOver = isDone ?? (() => ends.every(end => model.outputs.has(end)));
      await tui.enter(typed);
      const started = Date.now();
      const questions = [];
      while (!isOver() && Date.now() - started < cap) {
        await sleep(300);
        const now = tui.screen();
        const inAgent = WAITING.test(now);
        if (!inAgent && !QUESTION.test(now)) continue;
        const ours = OURS.test(now);
        questions.push(`${ours ? 'ours' : "Antigravity's"}${inAgent ? ' in an agent' : ''}`);
        if (ours || inAgent)
          console.log(now.split(/\r?\n/).slice(-18).join('\n').replace(/^/gm, '    '));
        tui.press(inAgent ? 'C-k' : key);
        // A No ends the turn, so no output comes.
        if (!inAgent && key === 'Escape') break;
        await sleep(1500);
      }
      await sleep(1500);
      return {questions, out: model.outputs.get(ends.at(-1)) ?? '', seen: tui.screen()};
    },
    /** A run with no one there, to its end. */
    headless: async (prompt, {flags = [], more = BOXED} = {}) => {
      settleAgy(cwd, more);
      await session([...flags, '-p', prompt, ...model.flags], {
        cwd,
        command: 'agy',
        env,
        cap: 40_000
      });
    },
    finish: async () => {
      model.close();
      await api.close();
      console.log(failed ? `\n${failed} checks failed` : '\nevery check passed');
      process.exit(failed ? 1 : 0);
    }
  };
};

export const isAnswered = () => existsSync(ANSWER);
