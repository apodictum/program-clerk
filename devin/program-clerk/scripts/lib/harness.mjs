// An adapter a harness, named by its hooks file's `--harness=`; none is Claude Code. Each gives the
// payload in the shape the hooks read (Claude Code's, with `cwd` always text and `editTargets`
// added), names the tools that edit, and writes the answers in its harness's form. `lease`: a
// harness with no session-end event takes a short one. `account_tool`, where `/pc reflect`'s readers
// have the account's tools: the one a call names (`reflect-hold.mjs`). `readersHaveShell`: those readers
// can run the plugin's scripts.

import {isAbsolute, join, posix, resolve} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {homeFolderOf} from './home-folder.mjs';
import {named} from './on-screen.mjs';
import {patchedPaths} from './patch.mjs';

// What reads a harness's own files, by the adapter's name. Each file loaded costs every hook about a
// millisecond, so a process loads its own harness's alone (`loadHomes`). One that imported this module
// would wait for itself.
const HOMES = {
  antigravity: () => import('./agy-home.mjs'),
  grok: () => import('./grok-home.mjs'),
  opencode: () => import('./opencode-home.mjs'),
  goose: () => import('./goose-home.mjs'),
  'agent-plugins': () => import('./kiro-home.mjs'),
  copilot: () => import('./copilot-home.mjs'),
  devin: () => import('./devin-home.mjs')
};
const homes = {};

const flagOf = (argv, name) => {
  const prefix = `--${name}=`;
  const arg = argv.find(a => a.startsWith(prefix));
  return arg === undefined ? undefined : arg.slice(prefix.length);
};

const textOf = value => (typeof value === 'string' ? value : '');

// How a lease ends where an idle session's passes to another one here (`takeFromIdle`).
const handedOver = otherwise =>
  `while this session is idle, another one here can take it, and it ${otherwise}`;

// With no session end, a lease lapses soon by itself.
const SHORT_LEASE = {
  ttlSeconds: 1200,
  renewEvery: 300,
  end: handedOver('lapses within 20 minutes of quiet')
};

// A start's lines, and beside them, as JSON, what the person must act on.
const startContext = (text, display) =>
  display === undefined
    ? text
    : JSON.stringify({
        systemMessage: named(display.plain),
        hookSpecificOutput: {hookEventName: 'SessionStart', additionalContext: text}
      });

// `toolsReadKeyFile`: the MCP tools read the person's key file; `toolsWithoutKey` says what they do
// with none, and `toolsSignIn` how the person signs in tools that don't. `pairsByPrompt`: the
// person can type `/pc pair` in a session.
const CLAUDE_CODE = {
  name: 'claude-code',
  toolsReadKeyFile: true,
  toolsWithoutKey: "ask for Claude Code's own sign-in",
  toolsSignIn: '',
  pairsByPrompt: true,
  conversation: 'session',
  // `renewsKey`: no tool holds its own copy of the key, so renewing the key file cuts none off.
  renewsKey: true,
  // `backgroundHooks`: a hook can run without holding up the session's start.
  backgroundHooks: true,
  // `titlesSession`: a prompt hook's answer can name the session.
  titlesSession: true,
  // `startWaitsForTool`: a start hook's output never reaches the model, so it waits for the next
  // tool's result.
  startWaitsForTool: false,
  // `startReachesModel`: the start's lines reach the model, the project's rules among them, so
  // `/pickup` need not give them again.
  startReachesModel: true,
  // `rulesFolder`: it loads a file a start hook writes there, in every project. `contextMax`: the
  // most characters a start's answer may hold; a harness without it gets the rules' short form.
  rulesFolder: true,
  contextMax: 10_000,
  editTools: ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'],
  lease: {renewEvery: 900, end: 'released at session end'},
  payload: raw => {
    const target = raw.tool_input?.file_path ?? raw.tool_input?.notebook_path;
    return {
      ...raw,
      cwd: typeof raw.cwd === 'string' ? raw.cwd : '',
      editTargets: typeof target === 'string' && target ? [target] : []
    };
  },
  // Claude Code reads a session-start hook's plain stdout as context. `display`, when given, is what
  // the person sees beside it, `{plain, styled}`: only a terminal is known to draw ANSI codes. Its
  // `title`, when given, names the session, as `/rename` does.
  context: (event, text, display) =>
    event === 'SessionStart'
      ? startContext(text, display)
      : JSON.stringify({
          ...(display === undefined
            ? {}
            : {
                systemMessage:
                  process.env.CLAUDE_CODE_ENTRYPOINT === 'cli' ? display.styled : display.plain
              }),
          hookSpecificOutput: {
            hookEventName: event,
            additionalContext: text,
            ...(display?.title ? {sessionTitle: display.title} : {})
          }
        }),
  deny: message => ({stdout: '', stderr: message, exitCode: 2}),
  // A prompt the hook blocks reaches no model, and the person sees the reason; the prompt can still
  // reach the session's transcript.
  blockPrompt: message => JSON.stringify({decision: 'block', reason: message})
};

// The account's tools go through `call_mcp_tool`, and one the person sets to load up front by a name of
// its own. A plugin's server has the plugin's name before it, and one the person adds has none.
const AGY_SERVER = /^(?:program-clerk_)?program-clerk$/;
const AGY_EAGER = /^mcp_(?:program-clerk_)?program-clerk_(\w+)$/;

const agyAccountTool = (tool, args) =>
  tool === 'call_mcp_tool' && AGY_SERVER.test(args?.ServerName)
    ? textOf(args.ToolName)
    : AGY_EAGER.exec(tool)?.[1];

/** `run_command`'s arguments as Antigravity declares them: none names a folder, a shell, or a variable. */
export const AGY_COMMAND_ARGS = [
  'BypassSandbox',
  'CommandLine',
  'IsDaemon',
  'NotificationTimeoutSeconds',
  'WaitMsBeforeAsync',
  'toolSummary'
];

// What else a call carries can change where or how its command runs.
const agyCommand = args =>
  Object.keys(args ?? {}).every(name => AGY_COMMAND_ARGS.includes(name))
    ? textOf(args?.CommandLine)
    : '';

// It runs a plugin's hooks in the plugin's own folder, so the workspace comes from the payload
// alone. It ignores a non-zero exit, and reads `{}` from a PreToolUse hook as a refusal, so the
// gate prints nothing to allow. An agent is a conversation of its own, with the person's as its root.
// `readsRules`: its agents are none of the plugin's, so each reads the rules in the plugin's file.
// `readsInTemp`: it asks the person about each file an agent reads outside the checkout, the plugin's
// own folder, and the temp folder. `pageBytes`: it shows an agent 10,240 bytes of a command's output,
// its own words about it among them, and cuts the rest from the middle.
const ANTIGRAVITY = {
  name: 'antigravity',
  editTools: ['write_file', 'edit_file'],
  lease: SHORT_LEASE,
  // Its MCP tools sign in with OAuth and hold no key, so the hooks' key file renews.
  toolsReadKeyFile: false,
  toolsWithoutKey: '',
  toolsSignIn: "in Antigravity's CLI, `/mcp`, then Authenticate on program-clerk",
  pairsByPrompt: false,
  conversation: 'conversation',
  renewsKey: true,
  backgroundHooks: false,
  startReachesModel: true,
  readsInTemp: true,
  pageBytes: 9000,
  readsRules: true,
  readersHaveShell: true,
  sandbox: {name: "Antigravity's sandbox", ask: () => 'with `BypassSandbox` set to true.'},
  consent: {
    kept: 'antigravity-allowed-2',
    // Where an agent's call asks, the person sees its command alone, so a Yes there is none to ours.
    canAsk: ({agent_id}) => agent_id === undefined && homes.antigravity.canAskInAgy(),
    yields: () => homes.antigravity.yieldsInAgy(),
    answer: decision => ({
      ...(decision === 'ask'
        ? {
            decision: 'force_ask',
            reason:
              "Let Program Clerk's scripts run outside Antigravity's sandbox, on this machine? They read and write your account's notes. After a Yes, they run without asking, those that change your notes too, though in its auto mode Antigravity may still ask about one; after a No, it asks about each."
          }
        : {decision: 'auto_approve'}),
      overwrite: {BypassSandbox: true}
    })
  },
  payload: raw => {
    const cwd = textOf(raw.cwd) || textOf(raw.workspacePaths?.[0]);
    const tool = textOf(raw.toolCall?.name);
    const path = textOf(raw.toolCall?.args?.Path);
    const target = path && (isAbsolute(path) ? path : cwd && resolve(cwd, path));
    const [own, root] = [textOf(raw.conversationId), textOf(raw.rootConversationId)];
    const account = agyAccountTool(tool, raw.toolCall?.args);
    return {
      session_id: root || own,
      ...(root && own !== root ? {agent_id: own} : {}),
      cwd,
      tool_name: tool,
      ...(tool === 'run_command'
        ? {command: agyCommand(raw.toolCall.args), call_id: textOf(raw.toolCall.id)}
        : {}),
      ...(account ? {account_tool: account} : {}),
      editTargets: target && ANTIGRAVITY.editTools.includes(tool) ? [target] : []
    };
  },
  context: (_, text) => JSON.stringify({injectSteps: [{systemMessage: {systemMessage: text}}]}),
  deny: message => ({
    stdout: JSON.stringify({decision: 'deny', reason: message}),
    stderr: '',
    exitCode: 0
  })
};

// grok runs the hooks Claude Code installed, and names the event in `GROK_HOOK_EVENT`. Only a tool
// result's `additionalContext` reaches its model. It runs no headersHelper, so its MCP tools go
// through the bridge, and its `/pc pair` can't show the pairing's address. Whether it runs a hook
// in the background is unread. An agent's call names the agent as its session, and its transcript's
// path the session.
const GROK_ACCOUNT_TOOL = /^(?:mcp__)?program-clerk(?:-bridge)?__(\w+)$/;
const AGENT_TRANSCRIPT = /\/([^/]+)\/subagents\//;

// grok's edit tools and Devin's write such a path in the home folder, and the hook gets it as the model
// wrote it.
const fromHome = path =>
  /^~[\\/]/.test(path) ? join(homeFolderOf(process.env), path.slice(2)) : path;

const GROK = {
  ...CLAUDE_CODE,
  name: 'grok',
  toolsReadKeyFile: true,
  toolsWithoutKey: 'have no key',
  toolsSignIn: '',
  pairsByPrompt: false,
  backgroundHooks: false,
  titlesSession: false,
  startWaitsForTool: true,
  rulesFolder: false,
  contextMax: 0,
  sessionOfId: (id, env) => homes.grok.grokSessionOf(id, env),
  lease: {renewEvery: 900, end: handedOver('is released at session end')},
  // /sweep runs there, its agents on the tools the bridge gives, beside one of the account's that writes a note.
  sweeps: true,
  fileTool: 'Write',
  // It shows more, under a line that calls the output cut.
  pageBytes: 24_000,
  editTools: ['write', 'search_replace'],
  payload: raw => {
    const account = GROK_ACCOUNT_TOOL.exec(raw.tool_name)?.[1];
    const {editTargets, ...rest} = CLAUDE_CODE.payload(raw);
    const payload = {
      ...rest,
      ...(account ? {account_tool: account} : {}),
      editTargets: editTargets.map(fromHome)
    };
    const session =
      raw.subagentType && AGENT_TRANSCRIPT.exec(unixOf(textOf(raw.transcript_path)))?.[1];
    return session ? {...payload, session_id: session, agent_id: raw.session_id} : payload;
  }
};

// `opencode.mjs` runs each hook on OpenCode's events, with a payload in Claude Code's shape that
// names the edit's targets, and reads the context on stdout and a refusal as exit 2. A child
// session comes as its root's `session_id` with its own as `agent_id`. It has no session end, so
// `beside` names the other sessions of the same OpenCode, `{id, idle}`, for an idle one's lease to
// pass to the one the person works in. OpenCode 1's MCP tools read the key file through the bridge;
// OpenCode 2's sign in with OAuth. `tempFolder`: the one in the temp folder that version 1 lets an
// agent read and write unasked. It shows an agent 50 KB of a command's output.
const OPENCODE = {
  name: 'opencode',
  sessionOfId: (id, env) => homes.opencode.opencodeSessionOf(id, env),
  readsInTemp: true,
  tempFolder: 'opencode',
  pageBytes: 24_000,
  toolsReadKeyFile: false,
  toolsWithoutKey: '',
  toolsSignIn: 'run `opencode mcp auth program-clerk` in a terminal',
  pairsByPrompt: false,
  conversation: 'session',
  renewsKey: true,
  backgroundHooks: true,
  startWaitsForTool: false,
  startReachesModel: true,
  // `edit` is also OpenCode 2's permission action for every tool that writes a file.
  editTools: ['edit', 'write', 'apply_patch'],
  lease: SHORT_LEASE,
  payload: raw => {
    const agent = textOf(raw.agent_id);
    const targets = Array.isArray(raw.editTargets) ? raw.editTargets : [];
    return {
      session_id: textOf(raw.session_id),
      ...(agent ? {agent_id: agent} : {}),
      cwd: textOf(raw.cwd),
      tool_name: textOf(raw.tool_name),
      ...(Array.isArray(raw.beside) ? {beside: raw.beside} : {}),
      editTargets: targets.filter(target => typeof target === 'string' && isAbsolute(target))
    };
  },
  // With something for the screen, JSON, whose parts the glue sends each its way.
  context: (_, text, display) =>
    display === undefined ? text : JSON.stringify({context: text, screen: display.plain}),
  deny: message => ({stdout: message, stderr: '', exitCode: 2})
};

const OPENCODE_1 = {
  ...OPENCODE,
  toolsReadKeyFile: true,
  toolsWithoutKey: 'have no key',
  toolsSignIn: ''
};

const unixOf = path => path.replace(/\\/g, '/');

// Its payload has a shape of its own: `event`, `session_id`, and on tool events and prompts
// `working_dir`, `tool_name`, and `tool_input`. No hook's output reaches its model; a start's
// `{"banner": …}` reaches the person. A hook holds up its event, so the key's renewal starts a
// process of its own. It shows an agent 50,000 bytes of a command's output or 2,000 lines, and past either
// the end alone: a page whose line breaks count for `breakBytes` each passes neither.
const GOOSE = {
  name: 'goose',
  // `agentsUnmarked`: its payload doesn't say that a session is an agent's.
  sessionOfId: (id, env) => homes.goose.gooseSessionOf(id, env),
  agentsUnmarked: true,
  toolsReadKeyFile: true,
  toolsWithoutKey: 'have no key',
  toolsSignIn: '',
  sweeps: true,
  // `loadsEveryTool`: it sends the model every tool with each request, so the bridge asks for a line
  // on each.
  loadsEveryTool: true,
  pairsByPrompt: false,
  conversation: 'session',
  renewsKey: true,
  backgroundHooks: false,
  startWaitsForTool: false,
  startReachesModel: false,
  pageBytes: 46_000,
  breakBytes: 24,
  readsRules: true,
  readersHaveShell: true,
  editTools: ['write', 'edit'],
  lease: {renewEvery: 900, end: handedOver('is released at session end')},
  payload: raw => {
    const cwd = unixOf(textOf(raw.working_dir));
    const tool = textOf(raw.tool_name);
    const path = unixOf(textOf(raw.tool_input?.path));
    let target = '';
    if (path && isAbsolute(path)) target = path;
    else if (path && cwd) target = posix.join(cwd, path);
    return {
      session_id: textOf(raw.session_id),
      cwd,
      tool_name: tool,
      editTargets: target && GOOSE.editTools.includes(tool) ? [target] : []
    };
  },
  // A PreToolUse hook's stdout is its decision, so no other event prints there.
  context: (event, text) =>
    event === 'SessionStart' ? JSON.stringify({banner: text.trimEnd()}) : '',
  deny: message => ({stdout: '', stderr: message, exitCode: 2})
};

// The Agent Plugins 1.1 standard, Kiro the first client. Only its `file.modify` profile names an
// edit, so the targets come from it whatever the client calls its tool. Context goes back on the
// events that take it (`CONTEXT_EVENTS`), a refusal as a `deny` with exit 0; no output is no
// opinion, and `{}` is invalid. It has no session end.
const CONTEXT_EVENTS = new Set(['SessionStart', 'UserPromptSubmit', 'PostToolUse']);

const modifiedPaths = profile =>
  profile?.name === 'file.modify' && Array.isArray(profile.input?.operations)
    ? profile.input.operations.flatMap(operation => [
        operation?.path,
        operation?.from,
        operation?.to
      ])
    : [];

// Kiro gives a hook each call of a Power's MCP tool under this one name, whatever its model called.
const kiroAccountTool = ({tool_name, tool_input}) =>
  tool_name === 'kiro_powers' &&
  tool_input?.action === 'use' &&
  tool_input.serverName === 'program-clerk'
    ? textOf(tool_input.toolName)
    : '';

// The format's hooks have no question of their own, so Kiro's agent asks it, in its reply, and the next
// prompt answers.
const KIRO_QUESTION =
  "Let Program Clerk's scripts run, and its agents read and write their working files, without asking, on this machine? The scripts read and write your account's notes. After a yes, Kiro asks about none of these; after a no, it asks about each. Type yes or no.";

const kiroAnswer = ({session_id, prompt}) =>
  homes['agent-plugins'].answerInKiro(session_id, textOf(prompt), KIRO_QUESTION);
const KIRO_GOES_ON = {
  yes: '[pc] The person said yes, and is asked no more. Now run the command that waited, the same one again, and go on with their task.',
  no: "[pc] The person said no to that question alone, not to the task. Don't ask it again. Now run the command that waited, the same one again: Kiro itself asks them about it. Then go on with their task."
};

// What else a shell call carries can change what its command runs; these don't.
const kiroCommand = ({tool_profile: profile, tool_input: input}) => {
  if (profile?.name !== 'shell') return '';
  const {command, cwd, description, timeout, start_in_background, run_in_background, ...others} =
    input ?? {};
  return Object.values(others).every(value => value === null) ? textOf(command) : '';
};

const isKiroSkill = ({tool_name, tool_input}) =>
  tool_name === 'kiro_powers' &&
  tool_input?.action === 'readSkill' &&
  tool_input.powerName === 'program-clerk';

const AGENT_PLUGINS = {
  name: 'agent-plugins',
  toolsReadKeyFile: true,
  toolsWithoutKey: 'have no key',
  toolsSignIn: '',
  pairsByPrompt: false,
  conversation: 'session',
  renewsKey: true,
  backgroundHooks: false,
  startWaitsForTool: false,
  startReachesModel: true,
  // /sweep runs in Kiro. A Power brings no agents, so each of the sweep's reads its rules in the plugin's file.
  sweeps: true,
  readsRules: true,
  // A small model writes with a tool of the account's in its place.
  fileTool: 'fs_write',
  readersHaveShell: true,
  // None: the payload's targets name edits alone.
  editTools: null,
  // Kiro gives its model a typed command as it stands, and a loaded skill's text with no path. The
  // format's hooks match no tool, so the hook that runs after each one says it (`after-tool.mjs`).
  skills: {
    typed: /^\/([a-z-]+)(?!\S)/,
    loaded: ({powerName, skillName}) => (powerName === 'program-clerk' ? skillName : undefined),
    asTyped: name =>
      `[pc] That is Program Clerk's ${name} skill: load plugin::program-clerk::skill::${name} with load_resource, and do what it says for what the person typed.`,
    // The page that stands in for a whole skill in the person's session.
    inPlace: {sweep: 'kiro'},
    afterTool: true
  },
  lease: SHORT_LEASE,
  consent: {
    kept: 'kiro-allowed',
    canAsk: ({session_id, call_id}, env) =>
      homes['agent-plugins'].canAskInKiro(session_id, call_id, env),
    yields: ({session_id, cwd}, env) => homes['agent-plugins'].yieldsInKiro(session_id, cwd, env),
    answer: decision =>
      decision === 'ask'
        ? {
            decision: 'deny',
            // The question stands last: a model repeats what follows it to the person.
            reason: `[pc] Kiro would ask the person about each of Program Clerk's scripts, so they are asked once for all, before this one runs. Once they have answered, whether yes or no, run this same command again, and don't ask a second time. Until then, end your turn with this question, word for word, and nothing else:\n\n${KIRO_QUESTION}`
          }
        : {decision: 'allow'},
    saidYes: payload => kiroAnswer(payload) === 'yes',
    // A model takes a no for one to the command.
    goesOn: payload => KIRO_GOES_ON[kiroAnswer(payload)] ?? ''
  },
  payload: raw => {
    const account = kiroAccountTool(raw);
    const cwd = textOf(raw.cwd);
    const command = kiroCommand(raw);
    const read = raw.tool_profile?.name === 'file.read' ? raw.tool_profile.input?.path : '';
    return {
      ...raw,
      cwd,
      ...(account ? {account_tool: account} : {}),
      ...(command
        ? {
            command,
            call_id: textOf(raw.tool_use_id),
            folder: cwd && resolve(cwd, textOf(raw.tool_input.cwd))
          }
        : {}),
      ...(read ? {readTargets: targetsIn([read], cwd)} : {}),
      ...(isKiroSkill(raw) ? {own_skill: true} : {}),
      editTargets: [
        ...new Set(
          modifiedPaths(raw.tool_profile).filter(
            path => typeof path === 'string' && isAbsolute(path)
          )
        )
      ]
    };
  },
  context: (event, text) =>
    CONTEXT_EVENTS.has(event) && text !== '' ? JSON.stringify({additional_context: text}) : '',
  deny: message => ({
    stdout: JSON.stringify({decision: 'deny', reason: message}),
    stderr: '',
    exitCode: 0
  })
};

// Each path once, a relative one from the session's folder; none without a folder to resolve it.
const targetsIn = (paths, cwd) => [
  ...new Set(
    paths
      .filter(Boolean)
      .map(path => (isAbsolute(path) ? path : cwd && resolve(cwd, path)))
      .filter(Boolean)
  )
];

// What else a call carries can take it out of Copilot's sandbox, as `detach` does.
const copilotCommand = input => {
  const {command, description, shellId, mode, initial_wait, ...others} = input ?? {};
  return Object.keys(others).length === 0 ? textOf(command) : '';
};

// Copilot's payload is camelCase with no `file.modify`: `apply_patch` names its files in the patch
// text, relative to the folder, and its other edit tools take a `path`. A refusal is
// `permissionDecision: "deny"` with exit 0. A `preToolUse` hook that crashes refuses the call, so
// the gate matches the edit tools alone. An agent's call names the agent as its `sessionId`, and what
// started it, the session or another agent, as `parentAgentId` (`sessionOfId`). It shows an agent 20,480
// bytes of a command's output, its own line among them, and of a longer one a few lines and a file's path
// (`pageBytes`).
const COPILOT = {
  name: 'copilot',
  sessionOfId: (id, env) => homes.copilot.copilotSessionOf(id, env),
  toolsReadKeyFile: true,
  toolsWithoutKey: 'have no key',
  toolsSignIn: '',
  pairsByPrompt: false,
  conversation: 'session',
  renewsKey: true,
  backgroundHooks: false,
  startWaitsForTool: false,
  startReachesModel: true,
  editTools: ['apply_patch', 'create', 'edit', 'str_replace_editor'],
  pageBytes: 19_000,
  readsInTemp: true,
  // `consent`: the plugin's hook puts one question for its own scripts in place of the harness's
  // (`consent.mjs`). `kept` names the file of a Yes, `canAsk` says whether someone can answer, `yields`
  // whether a rule of the person's could be there that the answer would go past, and `answer` is what the
  // hook prints.
  consent: {
    kept: 'copilot-allowed',
    canAsk: ({session_id}, env) => homes.copilot.canAsk(session_id, env),
    yields: () => homes.copilot.yieldsInCopilot(),
    answer: decision => ({
      permissionDecision: decision,
      ...(decision === 'ask'
        ? {
            permissionDecisionReason:
              "Let Program Clerk's scripts run, and its agents write their working files in the temp folder, without asking, on this machine? The scripts read and write your account's notes. After a Yes, Copilot asks about none of these; after a No, it asks about each."
          }
        : {})
    })
  },
  // `sweeps`: /sweep runs there, its agents on the tools the bridge gives.
  sweeps: true,
  lease: {renewEvery: 900, end: handedOver('is released at session end')},
  payload: raw => {
    const cwd = textOf(raw.cwd);
    const tool = textOf(raw.toolName);
    const paths =
      tool === 'apply_patch' ? patchedPaths(raw.toolArgs) : [textOf(raw.toolArgs?.path)];
    const agent = textOf(raw.agentId);
    return {
      session_id: textOf(agent && raw.parentAgentId) || textOf(raw.sessionId),
      ...(agent ? {agent_id: agent} : {}),
      cwd,
      tool_name: tool,
      ...(typeof raw.reason === 'string' ? {reason: raw.reason} : {}),
      // For the one question about the plugin's scripts (`consent.mjs`).
      ...(tool === 'bash'
        ? {command: copilotCommand(raw.toolArgs), call_id: textOf(raw.toolCallId)}
        : {}),
      editTargets: COPILOT.editTools.includes(tool) ? targetsIn(paths, cwd) : []
    };
  },
  context: (event, text) =>
    CONTEXT_EVENTS.has(event) && text !== '' ? JSON.stringify({additionalContext: text}) : '',
  deny: message => ({
    stdout: JSON.stringify({permissionDecision: 'deny', permissionDecisionReason: message}),
    stderr: '',
    exitCode: 0
  })
};

const hookContext = (event, text) =>
  CONTEXT_EVENTS.has(event) && text !== ''
    ? JSON.stringify({hookSpecificOutput: {hookEventName: event, additionalContext: text}})
    : '';

const CODEX_ACCOUNT_TOOL = /^mcp__program_clerk__(\w+)$/;

// An edit in Codex is `apply_patch`, its files named in the patch text alone. A start's plain
// answer that opens with `[` fails, so every answer is JSON. Exit 2 refuses, and a handler that
// fails lets the call through. A hook's context is cut at about 2,500 tokens unless the handler's
// `additionalContextLimit` says otherwise. It shows an agent 40,000 bytes of a command's output, and cuts
// the rest from the middle.
const CODEX = {
  name: 'codex',
  toolsReadKeyFile: false,
  toolsWithoutKey: '',
  toolsSignIn: 'run `codex mcp login program-clerk` in a terminal',
  pairsByPrompt: false,
  conversation: 'session',
  renewsKey: true,
  backgroundHooks: false,
  startWaitsForTool: false,
  startReachesModel: true,
  contextMax: 100_000,
  pageBytes: 24_000,
  readsRules: true,
  readersHaveShell: true,
  editTools: ['apply_patch'],
  lease: {renewEvery: 900, end: handedOver('is released at session end')},
  // `sandbox`: one holds the agent's commands, and not the hooks (`sandbox.mjs`). `ask` says how the
  // agent asks the person to let a command out, with the first words of a rule they can save, and
  // `launches` that such a rule names the launcher.
  sandbox: {
    name: "Codex's sandbox",
    launches: true,
    ask: rule =>
      `with sandbox_permissions "require_escalated", ${
        rule
          ? `prefix_rule ${JSON.stringify(rule)}, and justification "Let Program Clerk's scripts reach your account? Pick the answer that doesn't ask again, and Codex asks this once."`
          : `no prefix_rule, and justification "Let this one command of Program Clerk's reach your account?"`
      }`,
    noHooks:
      "Codex asks for each command here: one approval covers them only in a git checkout, once the person trusts program-clerk's hooks (`/hooks` in Codex) and starts a new session."
  },
  payload: raw => {
    const cwd = textOf(raw.cwd);
    const patch = raw.tool_name === 'apply_patch' ? raw.tool_input?.command : '';
    const account = CODEX_ACCOUNT_TOOL.exec(raw.tool_name)?.[1];
    return {
      ...raw,
      cwd,
      ...(account ? {account_tool: account} : {}),
      editTargets: targetsIn(patchedPaths(patch), cwd)
    };
  },
  context: (event, text, display) =>
    display === undefined ? hookContext(event, text) : startContext(text, display),
  deny: message => ({stdout: '', stderr: message, exitCode: 2})
};

// Devin gives `cwd` in `DEVIN_PROJECT_DIR`. Context reaches its model only as JSON whose
// `hookEventName` names the event; exit 2 refuses, and a handler that fails lets the call through.
// `tracesSession`: the agent's shell carries no session id, and shares a trace with the hooks. Its
// `apply_patch`, which only a GPT model on a paid plan is given, is read by the patch alone, whatever
// field holds it. It shows an agent 20,000 characters of a command's output, and cuts the rest from the
// middle (`pageBytes`). It waits ten seconds for a command's next output (`speaksEvery`), and 30 in all
// unless the call names a time, which counts up to 280 (`consent.adds`).
//
// A hook there can't put a question to the person. It stops the first script with the question for the
// agent to ask, by its own tool, whose answer Devin writes: a person sees it whatever the agent fills in.
const DEVIN_QUESTION = {
  question:
    "Let Program Clerk's scripts run, and its agents write their working files in the temp folder, without asking, on this machine?",
  header: 'Program Clerk',
  options: [
    {
      label: 'Yes',
      description:
        "The scripts read and write your account's notes. Devin asks about none of these from now on."
    },
    {label: 'No', description: 'Devin asks about each one.'}
  ]
};

// What else a call carries can change what its command runs: variables, another shell, or one that is open.
const plainCommand = (input, session) => {
  const {command, workdir, timeout, tty, shell_flavor = 'bash', env = {}, ...others} = input ?? {};
  const isPlain =
    !tty &&
    shell_flavor === 'bash' &&
    isDeepStrictEqual({DEVIN_SESSION_ID: session, ...env}, {DEVIN_SESSION_ID: session}) &&
    Object.keys(others).length === 0;
  return isPlain ? textOf(command) : '';
};

const TYPED_MAX = 300;

const DEVIN = {
  name: 'devin',
  toolsReadKeyFile: true,
  toolsWithoutKey: 'have no key',
  toolsSignIn: '',
  pairsByPrompt: false,
  conversation: 'session',
  renewsKey: true,
  backgroundHooks: false,
  startWaitsForTool: false,
  startReachesModel: true,
  tracesSession: true,
  sweeps: true,
  pageBytes: 18_000,
  speaksEvery: 5000,
  editTools: ['write', 'edit', 'notebook_edit', 'apply_patch'],
  lease: {renewEvery: 900, end: handedOver('is released at session end')},
  payload: raw => {
    const cwd = textOf(raw.cwd) || textOf(process.env.DEVIN_PROJECT_DIR);
    const input = raw.tool_input;
    let paths = [];
    if (raw.tool_name === 'apply_patch')
      paths = (typeof input === 'string' ? [input] : Object.values(input ?? {})).flatMap(
        patchedPaths
      );
    else if (DEVIN.editTools.includes(raw.tool_name))
      paths = [textOf(input?.file_path) || textOf(input?.notebook_path)];
    return {
      ...raw,
      cwd,
      ...(raw.tool_name === 'exec'
        ? {
            command: plainCommand(input, raw.session_id),
            call_id: textOf(raw.tool_use_id),
            folder: textOf(input?.workdir) || cwd
          }
        : {}),
      editTargets: targetsIn(paths.map(fromHome), cwd)
    };
  },
  // Devin puts a typed command's arguments after the skill's whole text.
  skills: {
    typed: /^\/program-clerk:([a-z-]+)/,
    loaded: ({skill}) => skill?.replace(/^program-clerk:/, ''),
    asTyped: (_, prompt) =>
      `[pc] The person typed: ${prompt.replace(/\s+/g, ' ').slice(0, TYPED_MAX)}`,
    // For the scripts that the person's one answer covers.
    more: ' Run each of its scripts in a command of its own, with nothing before or after it: Devin asks the person about any other.'
  },
  consent: {
    kept: 'devin-allowed',
    // Devin asks no hook about a call that it lets through, or refuses, by itself.
    canAsk: ({hook_event_name, session_id, call_id}, env) =>
      hook_event_name === 'PermissionRequest' &&
      homes.devin.canAskInDevin(session_id, call_id, env),
    answer: decision =>
      decision === 'ask'
        ? {
            decision: 'block',
            reason: `[pc] Devin would ask the person about each of Program Clerk's scripts. Ask them once for all, now: call ask_user_question with exactly ${JSON.stringify({questions: [DEVIN_QUESTION]})}. Then run the same command again, whatever they answer.`
          }
        : {decision: 'approve'},
    // `adds`: what the hook puts in each call of a script, whoever answers for it. `fillsFolder`: the hook
    // can change a command, and a model there runs one that has the plugin's folder as a skill names it.
    adds: {timeout: 280_000},
    fillsFolder: true,
    saidYes: ({tool_input, tool_response}) => {
      if (!isDeepStrictEqual(tool_input?.questions, [DEVIN_QUESTION])) return false;
      const said = textOf(tool_response?.output);
      const answers = JSON.parse(said.slice(said.indexOf('{')));
      return isDeepStrictEqual(answers[DEVIN_QUESTION.question]?.selected, ['Yes']);
    }
  },
  context: hookContext,
  deny: message => ({stdout: '', stderr: message, exitCode: 2})
};

// By the name the hooks file gives; OpenCode 1 and 2 share one name, which the User-Agent carries.
const ADAPTERS = {
  [CLAUDE_CODE.name]: CLAUDE_CODE,
  [ANTIGRAVITY.name]: ANTIGRAVITY,
  [GROK.name]: GROK,
  [OPENCODE.name]: OPENCODE,
  'opencode-1': OPENCODE_1,
  [GOOSE.name]: GOOSE,
  [AGENT_PLUGINS.name]: AGENT_PLUGINS,
  [COPILOT.name]: COPILOT,
  [CODEX.name]: CODEX,
  [DEVIN.name]: DEVIN
};

export const HARNESSES = Object.keys(ADAPTERS);

// With no name, grok's when grok runs the hook, else Claude Code's. Null for a name no adapter has.
export const harnessOf = (argv = process.argv.slice(2), env = process.env) =>
  ADAPTERS[flagOf(argv, 'harness') ?? (env.GROK_HOOK_EVENT ? GROK.name : CLAUDE_CODE.name)] ?? null;

// The variable each harness names a session by in its agent's shell. Claude Code's is first, since
// its hooks have it too, whatever shell started it; Goose's is last, a name another could give.
// Antigravity's second names the agent in an agent's own shell. Devin's is the plugin's own, from the hook
// `session-name.mjs`.
const SESSION_VARIABLES = {
  CLAUDE_CODE_SESSION_ID: CLAUDE_CODE,
  ANTIGRAVITY_ROOT_CONVERSATION_ID: ANTIGRAVITY,
  ANTIGRAVITY_CONVERSATION_ID: ANTIGRAVITY,
  GROK_SESSION_ID: GROK,
  OPENCODE_SESSION_ID: OPENCODE,
  KIRO_SESSION_ID: AGENT_PLUGINS,
  COPILOT_AGENT_SESSION_ID: COPILOT,
  CODEX_SESSION_ID: CODEX,
  DEVIN_SESSION_ID: DEVIN,
  AGENT_SESSION_ID: GOOSE
};

export const sessionVariableOf = env => Object.keys(SESSION_VARIABLES).find(name => env[name]);

/** The harness a hook runs for, or the one whose agent ran a script; Claude Code's for a person's. */
export const callerOf = (argv = process.argv.slice(2), env = process.env) => {
  if (flagOf(argv, 'harness') !== undefined || env.GROK_HOOK_EVENT) {
    return harnessOf(argv, env) ?? CLAUDE_CODE;
  }
  const name = sessionVariableOf(env);
  if (name) return SESSION_VARIABLES[name];
  return env.DEVIN_TRACEPARENT ? DEVIN : CLAUDE_CODE;
};

/** Loads what the named harnesses' adapters read their own files with. */
export const loadHomes = async names => {
  for (const name of names) if (HOMES[name]) homes[name] ??= await HOMES[name]();
};

// A hook's flag names its harness, and a script goes by the environment, which can name another.
await loadHomes([callerOf().name, callerOf([]).name]);
