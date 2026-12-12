// What a hook reads from its harness and how it answers there. A harness's own hooks file names it
// with `--harness=<name>`; none is Claude Code. Each adapter turns its harness's payload into the
// shape the hooks read (Claude Code's, with `cwd` always text, '' for none, and `editTargets`
// added), names the tools that edit, and writes the hooks' answers in the harness's own form, so a
// port adds an adapter here and no hook changes. `lease` is how long a session's lease lives and how
// often the hooks renew it: a harness with no session-end event takes a short one.

import {isAbsolute, posix, resolve} from 'node:path';

const flagOf = (argv, name) => {
  const prefix = `--${name}=`;
  const arg = argv.find(a => a.startsWith(prefix));
  return arg === undefined ? undefined : arg.slice(prefix.length);
};

const textOf = value => (typeof value === 'string' ? value : '');

// `toolsReadKeyFile`: the MCP tools read the person's key file, through Claude Code's headersHelper.
// `toolsWithoutKey` says what they do when it holds none; `toolsSignIn`, for tools that read no key
// file, how the person signs them in. `pairsByPrompt`: the person can type `/pc pair` in a session.
// `conversation`: the harness's word for a session.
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
  // `startWaitsForTool`: a start hook's output never reaches the model, so it waits for the next
  // tool's result.
  startWaitsForTool: false,
  // `startReachesModel`: the start's lines reach the model, the project's rules among them, so
  // `/pickup` need not give them again.
  startReachesModel: true,
  // `rulesFolder`: it loads a file a start hook writes to the person's rules folder, in every project.
  // `contextMax`: the most characters a start hook's answer may hold, known for a harness that is
  // given the rules above the project in full; one without it gets their short form.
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
  // the person sees beside it, `{plain, styled}`: only a terminal is known to draw ANSI codes.
  context: (event, text, display) =>
    event === 'SessionStart'
      ? text
      : JSON.stringify({
          ...(display === undefined
            ? {}
            : {
                systemMessage:
                  process.env.CLAUDE_CODE_ENTRYPOINT === 'cli' ? display.styled : display.plain
              }),
          hookSpecificOutput: {hookEventName: event, additionalContext: text}
        }),
  deny: message => ({stdout: '', stderr: message, exitCode: 2}),
  // A prompt the hook blocks reaches no model, and the person sees the reason; the prompt can still
  // reach the session's transcript.
  blockPrompt: message => JSON.stringify({decision: 'block', reason: message})
};

// Antigravity runs a plugin's hooks in the plugin's own folder, so the workspace comes from the
// payload alone. It ignores a non-zero exit, and its PreToolUse reads `{}` as a refusal, so the gate
// prints nothing to allow.
const ANTIGRAVITY = {
  name: 'antigravity',
  editTools: ['write_file', 'edit_file'],
  lease: {
    ttlSeconds: 1200,
    renewEvery: 300,
    end: 'lapses within 20 minutes once the session goes quiet'
  },
  // Its MCP tools sign in to the account with OAuth, once the person starts it, and read no key file;
  // so they hold no key, and the hooks' key file renews. It has no background hook.
  toolsReadKeyFile: false,
  toolsWithoutKey: '',
  toolsSignIn: "in Antigravity's CLI, `/mcp`, then Authenticate on program-clerk",
  pairsByPrompt: false,
  conversation: 'conversation',
  renewsKey: true,
  backgroundHooks: false,
  startReachesModel: true,
  payload: raw => {
    const cwd = textOf(raw.cwd) || textOf(raw.workspacePaths?.[0]);
    const tool = textOf(raw.toolCall?.name);
    const path = textOf(raw.toolCall?.args?.Path);
    const target = path && (isAbsolute(path) ? path : cwd && resolve(cwd, path));
    return {
      session_id: textOf(raw.conversationId),
      cwd,
      tool_name: tool,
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

// Grok Build's grok runs the hooks Claude Code installed, with Claude Code's payload fields beside its
// own, and names the event in `GROK_HOOK_EVENT`. Of a hook's answers, only a tool result's
// `additionalContext` reaches its model. Whether it runs a hook in the background is unread. It runs
// no headersHelper, and the account system admits no client document of its, so its MCP tools reach
// the account through the plugin's bridge, which reads the key file; its `/pc pair` can't show the
// pairing's address.
const GROK = {
  ...CLAUDE_CODE,
  name: 'grok',
  toolsReadKeyFile: true,
  toolsWithoutKey: 'have no key',
  toolsSignIn: '',
  pairsByPrompt: false,
  backgroundHooks: false,
  startWaitsForTool: true,
  rulesFolder: false,
  contextMax: 0,
  editTools: ['write', 'search_replace']
};

// OpenCode runs no hooks file: the plugin's entry, `opencode.mjs`, runs each hook in a process of its
// own on OpenCode's events, with a payload in Claude Code's shape that names the edit's targets, and
// reads the answers as text: the context on stdout, a refusal as exit 2 with its message. A child
// session (a sub-agent's) comes as its root's `session_id` with its own as `agent_id`. OpenCode has
// no session end. OpenCode 2's MCP tools sign in with OAuth; OpenCode 1's read the key file through
// the plugin's bridge, so the glue names OpenCode 1's adapter with `--harness=opencode-1`.
const OPENCODE = {
  name: 'opencode',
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
  lease: {
    ttlSeconds: 1200,
    renewEvery: 300,
    end: 'lapses within 20 minutes once the session goes quiet'
  },
  payload: raw => {
    const agent = textOf(raw.agent_id);
    const targets = Array.isArray(raw.editTargets) ? raw.editTargets : [];
    return {
      session_id: textOf(raw.session_id),
      ...(agent ? {agent_id: agent} : {}),
      cwd: textOf(raw.cwd),
      tool_name: textOf(raw.tool_name),
      editTargets: targets.filter(target => typeof target === 'string' && isAbsolute(target))
    };
  },
  context: (_, text) => text,
  deny: message => ({stdout: message, stderr: '', exitCode: 2})
};

const OPENCODE_1 = {
  ...OPENCODE,
  toolsReadKeyFile: true,
  toolsWithoutKey: 'have no key',
  toolsSignIn: ''
};

const unixOf = path => path.replace(/\\/g, '/');

// Goose runs the hooks file at the repository's root, each command with `sh -c`, its payload of its
// own shape: `event`, `session_id`, and on tool events and prompts `working_dir`, `tool_name`, and
// `tool_input`. No hook's output reaches its model; a SessionStart hook's `{"banner": …}` reaches
// the person, and a PreToolUse refusal is Claude Code's. Its MCP tools sign in with OAuth, and a hook
// holds up its event, so the key's renewal starts a process of its own.
const GOOSE = {
  name: 'goose',
  toolsReadKeyFile: false,
  toolsWithoutKey: '',
  toolsSignIn:
    "add the account's MCP server with `goose configure`, as the README's Goose section says, and the next session signs in, in a browser on this machine",
  pairsByPrompt: false,
  conversation: 'session',
  renewsKey: true,
  backgroundHooks: false,
  startWaitsForTool: false,
  startReachesModel: false,
  editTools: ['write', 'edit'],
  lease: {renewEvery: 900, end: 'released at session end'},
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

// A client of the Agent Plugins 1.1 standard, Kiro the first, runs the package's `hooks.json` in
// the package's folder, its payload in Claude Code's field names. Only its `file.modify` profile
// names an edit, with absolute paths, so the targets come from it whatever the client calls its
// tool. Context goes back as `additional_context` on the events that take it (`CONTEXT_EVENTS`), a
// refusal as a `deny` with exit 0; no output is no opinion, and `{}` is invalid. Its MCP tools are
// the plugin's bridge, which reads the key file. It has no session end.
const CONTEXT_EVENTS = new Set(['SessionStart', 'UserPromptSubmit', 'PostToolUse']);

const modifiedPaths = profile =>
  profile?.name === 'file.modify' && Array.isArray(profile.input?.operations)
    ? profile.input.operations.flatMap(operation => [
        operation?.path,
        operation?.from,
        operation?.to
      ])
    : [];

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
  // None: the payload's targets name edits alone.
  editTools: null,
  lease: {
    ttlSeconds: 1200,
    renewEvery: 300,
    end: 'lapses within 20 minutes once the session goes quiet'
  },
  payload: raw => ({
    ...raw,
    cwd: textOf(raw.cwd),
    editTargets: [
      ...new Set(
        modifiedPaths(raw.tool_profile).filter(path => typeof path === 'string' && isAbsolute(path))
      )
    ]
  }),
  context: (event, text) =>
    CONTEXT_EVENTS.has(event) && text !== '' ? JSON.stringify({additional_context: text}) : '',
  deny: message => ({
    stdout: JSON.stringify({decision: 'deny', reason: message}),
    stderr: '',
    exitCode: 0
  })
};

// Copilot CLI runs the Agent Plugins package's `com.github.copilot/hooks/hooks.json`, never its root
// `hooks.json`, with a camelCase payload (`sessionId`, `toolName`, `toolArgs`) and no `file.modify`:
// `apply_patch` names its files in the patch text, relative to the folder, and its other edit tools
// take a `path`. Context is a top-level `additionalContext`, a refusal `permissionDecision: "deny"`
// with exit 0. A `preToolUse` hook that crashes refuses the call, so the gate matches the edit tools
// alone. Its MCP tools are the package's bridge, which reads the key file.
const PATCHED_FILE = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/;

const patchedPaths = patch =>
  typeof patch === 'string'
    ? patch
        .split(/\r?\n/)
        .map(line => PATCHED_FILE.exec(line)?.[1].trim())
        .filter(Boolean)
    : [];

// Each path once, a relative one from the session's folder; none without a folder to resolve it.
const targetsIn = (paths, cwd) => [
  ...new Set(
    paths
      .filter(Boolean)
      .map(path => (isAbsolute(path) ? path : cwd && resolve(cwd, path)))
      .filter(Boolean)
  )
];

const COPILOT = {
  name: 'copilot',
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
  lease: {renewEvery: 900, end: 'released at session end'},
  payload: raw => {
    const cwd = textOf(raw.cwd);
    const tool = textOf(raw.toolName);
    const paths =
      tool === 'apply_patch' ? patchedPaths(raw.toolArgs) : [textOf(raw.toolArgs?.path)];
    return {
      session_id: textOf(raw.sessionId),
      cwd,
      tool_name: tool,
      ...(typeof raw.reason === 'string' ? {reason: raw.reason} : {}),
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

// Codex runs `.codex-plugin/plugin.json`'s `hooks/codex.json`, each command one string run by a
// shell with `${PLUGIN_ROOT}`, since Codex drops a handler's `args`. Its payload is Claude Code's, and
// an edit is `apply_patch`, its files named in the patch text alone. A start's plain answer that
// opens with `[` fails there, so every answer is JSON. A handler that fails lets the call through,
// and exit 2 refuses it. Its MCP tools sign in with OAuth. It cuts a hook's context at about 2,500
// tokens unless the handler's `additionalContextLimit` says otherwise.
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
  editTools: ['apply_patch'],
  lease: {renewEvery: 900, end: 'released at session end'},
  payload: raw => {
    const cwd = textOf(raw.cwd);
    const patch = raw.tool_name === 'apply_patch' ? raw.tool_input?.command : '';
    return {...raw, cwd, editTargets: targetsIn(patchedPaths(patch), cwd)};
  },
  context: (event, text) =>
    CONTEXT_EVENTS.has(event) && text !== ''
      ? JSON.stringify({hookSpecificOutput: {hookEventName: event, additionalContext: text}})
      : '',
  deny: message => ({stdout: '', stderr: message, exitCode: 2})
};

// Devin runs the root `hooks.json` of its package, `devin/program-clerk/`, each command one string
// run with `${PLUGIN_ROOT}`, since it drops a handler's `args`. Its payload is Claude Code's but for `cwd`, which comes in
// `DEVIN_PROJECT_DIR`, and an edit is `write` or `edit`, its absolute `file_path` the target. Context
// reaches the model only as JSON whose `hookEventName` names the event; exit 2 refuses, and a
// handler that fails lets the call through. It runs no headersHelper, so its MCP tools are the
// bridge, which reads the key file. The agent's shell carries no session id.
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
  editTools: ['write', 'edit'],
  lease: {renewEvery: 900, end: 'released at session end'},
  payload: raw => {
    const cwd = textOf(raw.cwd) || textOf(process.env.DEVIN_PROJECT_DIR);
    const edits = DEVIN.editTools.includes(raw.tool_name);
    return {
      ...raw,
      cwd,
      editTargets: edits ? targetsIn([textOf(raw.tool_input?.file_path)], cwd) : []
    };
  },
  context: CODEX.context,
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

/**
 * The adapter the hooks file names; with none, grok's when grok runs the hook, else Claude Code's.
 * Null for a name no adapter has.
 */
export const harnessOf = (argv = process.argv.slice(2), env = process.env) =>
  ADAPTERS[flagOf(argv, 'harness') ?? (env.GROK_HOOK_EVENT ? GROK.name : CLAUDE_CODE.name)] ?? null;
