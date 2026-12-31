// OpenCode 1 calls `setup` too, with a context that has no `tool` or `event` domain, where it does
// nothing. Fails open: a hook that cannot run or runs out of time changes nothing, and a missing
// `node` is said once in a session's start lines.

import {spawn} from 'node:child_process';
import {appendFileSync, readFileSync, readdirSync} from 'node:fs';
import {isAbsolute, posix} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ON_SCREEN, SCREEN_RPC, toastOf} from './on-screen.mjs';
import {historyOf, historyTime, withLine} from './opencode-typed.mjs';
import {patchedPaths} from './patch.mjs';
import {SWEEP_TOOLS, wholeListAddress} from './skill-tools.mjs';

/** A path in Unix form, its backslashes made slashes: the glue joins and compares paths so alone. */
export const unixOf = path => path.replace(/\\/g, '/');

// `path` in the Unix-form folder `cwd`. The platform's test says whether it is absolute, since only
// Windows' sees a drive letter.
const within = (cwd, path) => (isAbsolute(path) ? unixOf(path) : posix.join(cwd, unixOf(path)));

const ROOT = unixOf(fileURLToPath(new URL('../../', import.meta.url)));

// OpenCode 1's adapter differs from OpenCode 2's in its MCP tools, which read the key file.
const OPENCODE_1 = '--harness=opencode-1';
const OPENCODE_2 = '--harness=opencode';
const HOOK_TIMEOUT_MS = 5000;
const START_HOOKS = [
  ['lease-claim'],
  ['brief'],
  ['account-rules', '--whose=team'],
  ['account-rules', '--whose=me'],
  ['rules'],
  ['session-mark']
];
const EDIT_TOOLS = new Set(['edit', 'write', 'apply_patch']);
// A session can be resumed long after OpenCode started, so the oldest is dropped past this many; a
// dropped session runs its start again at its next event.
export const SESSIONS_KEPT = 256;
/** How long the hooks' lease lasts here with no renewal, as `SHORT_LEASE` (`harness.mjs`) says. */
export const LEASE_S = 1200;
// A hook renews a while after its session is heard from.
const HEARD_MS = (LEASE_S + 60) * 1000;
const MCP_NAME = 'program-clerk';
const LINES_KEY = 'program-clerk';
// The agents a skill starts, from the files Claude Code's are made of, hidden from the person's menus.
const AGENTS = ['reflect', 'sweep', 'sweep-tools'];
// The skills a person starts by name; the agents load the rest by themselves.
const COMMANDS = ['pickup', 'wrap', 'pc', 'ingest', 'sweep'];
// OpenCode 1 ends a command at two minutes, and the plugin's scripts bound their own waits.
const SCRIPT_TIMEOUT_MS = 600_000;

// `{code, stdout}`, or `{failed}` when no process started. A background run answers at once and
// outlives its caller.
export const runNode = (
  script,
  payload,
  {
    env = process.env,
    timeoutMs = HOOK_TIMEOUT_MS,
    background = false,
    command = 'node',
    args = [],
    harness = OPENCODE_2
  } = {}
) =>
  new Promise(done => {
    let child;
    try {
      child = spawn(command, [script, ...args, harness], {
        env,
        stdio: ['pipe', background ? 'ignore' : 'pipe', 'ignore'],
        detached: background,
        windowsHide: true
      });
    } catch (error) {
      done({failed: error.message});
      return;
    }
    let stdout = '';
    let timer;
    child.on('error', error => {
      clearTimeout(timer);
      done({failed: error.message});
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(payload));
    if (background) {
      child.unref();
      done({code: null, stdout: ''});
      return;
    }
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => (stdout += chunk));
    timer = setTimeout(() => child.kill(), timeoutMs);
    child.on('close', code => {
      clearTimeout(timer);
      done({code, stdout});
    });
  });

// A start hook's lines for the model, and what it has for the person's screen, which comes as JSON.
const startOf = ({stdout = ''}) => {
  try {
    const {context, screen} = JSON.parse(stdout);
    if (typeof context === 'string') return {context, screen};
  } catch {
    // the lines alone
  }
  return {context: stdout};
};

// How a skill's text names the plugin's folder, which Claude Code alone writes out.
const FOLDER = '${CLAUDE_PLUGIN_ROOT}';
const withFolder = (text, root) => text.replaceAll(FOLDER, () => root.replace(/\/$/, ''));

const frontmatterOf = text => {
  const [, head = '', body = text] = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text) ?? [];
  const fields = {};
  let key = '';
  for (const line of head.split(/\r?\n/)) {
    const field = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (field) {
      key = field[1];
      fields[key] = field[2].trim();
    } else if (key && /^\s+\S/.test(line)) fields[key] = `${fields[key]} ${line.trim()}`.trim();
  }
  return {fields, body};
};

export const skillOf = text => {
  const {fields, body} = frontmatterOf(text);
  return {name: fields.name ?? '', description: fields.description ?? '', body};
};

export const skillsIn = root => {
  const dir = posix.join(root, 'skills');
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const skills = [];
  for (const folder of names.sort()) {
    const path = posix.join(dir, folder, 'SKILL.md');
    let text;
    try {
      text = readFileSync(path, 'utf8');
    } catch {
      continue;
    }
    const {name, description, body} = skillOf(text);
    if (name) skills.push({id: name, name, description, path, content: withFolder(body, root)});
  }
  return skills;
};

const ACCOUNT_TOOL = /\bmcp__program-clerk__(\w+)/g;
// What each of OpenCode's own tools is called in an agent's file, by the permission it goes by in either
// version. Left out: `execute`, without which version 2 sends every tool of every server, and `task`,
// which version 1 keeps from an agent by itself.
const OWN_TOOLS = {
  bash: 'Bash',
  edit: 'Write',
  glob: 'Glob',
  grep: 'Grep',
  question: 'AskUserQuestion',
  read: 'Read',
  shell: 'Bash',
  skill: 'Skill',
  subagent: 'Agent',
  webfetch: 'WebFetch',
  websearch: 'WebSearch'
};

/**
 * The agents of `AGENTS`, by the names the skills give them, each with the account's tools its file names
 * and, in `unnamed`, OpenCode's own that it doesn't: each is sent with every request of the agent's, and
 * with `skill` the list of every skill on the machine.
 */
export const agentsIn = root =>
  AGENTS.flatMap(name => {
    try {
      const {fields, body} = frontmatterOf(
        readFileSync(posix.join(root, 'agents', `${name}.md`), 'utf8')
      );
      const {description = '', tools: named = ''} = fields;
      const names = named.split(/,\s*/);
      return [
        {
          id: `program-clerk:${name}`,
          description,
          prompt: withFolder(body.trim(), root),
          tools: [...named.matchAll(ACCOUNT_TOOL)].map(([, tool]) => tool),
          unnamed: Object.keys(OWN_TOOLS).filter(tool => !names.includes(OWN_TOOLS[tool]))
        }
      ];
    } catch {
      return [];
    }
  });

export const mcpUrlOf = root => {
  try {
    const url = JSON.parse(readFileSync(posix.join(root, '.mcp.json'), 'utf8')).mcpServers?.[
      MCP_NAME
    ]?.url;
    return typeof url === 'string' ? url : '';
  } catch {
    return '';
  }
};

/** The files an `apply_patch` call writes, from its patch's file headers, against `cwd`. */
export const patchTargets = (patch, cwd) => patchedPaths(patch).map(path => within(cwd, path));

const commandText = (name, args) =>
  `Load Program Clerk's \`${name}\` skill with the skill tool, and follow it.${args ? `\n\n${args}` : ''}`;

// Keeps `map` to SESSIONS_KEPT entries, the least recently set dropped first.
const remember = (map, key, value) => {
  map.delete(key);
  map.set(key, value);
  if (map.size > SESSIONS_KEPT) map.delete(map.keys().next().value);
  return value;
};

const toolName = (server, tool) => `${server.replace(/[^\w-]/g, '_')}_${tool}`;
const accountTool = tool => toolName(MCP_NAME, tool);

// In OpenCode 1 the last rule that matches a tool decides, and a name the person has a rule on keeps
// its place among theirs.
const rulesFor = (names, effect, theirs = {}) =>
  Object.fromEntries(names.filter(name => !(name in theirs)).map(name => [name, effect]));

// What the person's rules say of the tool `name`, undefined where none matches.
const ruleOn = (name, theirs) =>
  Object.entries(theirs).findLast(([pattern]) => {
    const literal = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`^${literal.replaceAll('*', '.*').replaceAll('?', '.')}$`).test(name);
  })?.[1];

// OpenCode 1 sends an agent every tool it may call with each request, so it may call those its file
// names alone. An agent's rules come after the person's, so what theirs say of a named tool is said again
// after the denials.
const permissionOf = ({tools, unnamed}, servers, theirs) => {
  const denied = [...[MCP_NAME, ...servers].map(server => toolName(server, '*')), ...unnamed];
  const named = tools.map(accountTool).map(name => [name, ruleOn(name, theirs) ?? 'allow']);
  return {...rulesFor(denied, 'deny'), ...Object.fromEntries(named)};
};

// Each only where the person's own configuration has none of that name. OpenCode 1 registers an
// OAuth client only dynamically, which the account system doesn't take, so its tools go through the
// bridge; and it sends every tool with every request, so it asks for `core` and the skills' tools
// alone, each described in a line, and keeps those only the sweep's agents call out of a session's.
const configure = (cfg, {root, skills, agents, url}) => {
  cfg.skills = {...cfg.skills, paths: [...(cfg.skills?.paths ?? []), posix.join(root, 'skills')]};
  const commands = {};
  for (const skill of skills.filter(s => COMMANDS.includes(s.name)))
    commands[skill.name] = {
      template: commandText(skill.name, '$ARGUMENTS'),
      description: skill.description
    };
  cfg.command = {...commands, ...cfg.command};
  const theirs = cfg.permission ?? {};
  cfg.permission = {...rulesFor(SWEEP_TOOLS.map(accountTool), 'deny', theirs), ...theirs};
  const servers = Object.keys(cfg.mcp ?? {});
  cfg.agent = {...cfg.agent};
  for (const agent of agents)
    cfg.agent[agent.id] = {
      description: agent.description,
      prompt: agent.prompt,
      mode: 'subagent',
      hidden: true,
      permission: permissionOf(agent, servers, theirs),
      ...cfg.agent[agent.id]
    };
  if (url)
    cfg.mcp = {
      [MCP_NAME]: {
        type: 'local',
        command: [
          'node',
          posix.join(root, 'scripts', 'mcp-bridge.mjs'),
          OPENCODE_1,
          wholeListAddress(url, {sweeps: true})
        ]
      },
      ...cfg.mcp
    };
};

// A completed tool's result with each text the model reads of it given to `change`.
const changed = (result, change) => {
  const {content} = result ?? {};
  if (typeof content === 'string') return {...result, content: change(content)};
  if (!Array.isArray(content)) return result;
  const texts = content.map(part =>
    typeof part?.text === 'string' ? {...part, text: change(part.text)} : part
  );
  return {...result, content: texts};
};

// A completed tool's result with `text` after what the model reads of it.
const withText = (result, text) => {
  if (typeof result?.content === 'string')
    return {...result, content: `${result.content}\n\n${text}`};
  if (Array.isArray(result?.content))
    return {...result, content: [...result.content, {type: 'text', text}]};
  // A structured `output` with no `content` stays as it is: text beside it could replace what the
  // model reads of it.
  return result?.output === undefined ? {...result, content: text} : result;
};

// An opt-in record of what the glue does, for a run that shows a harness's behavior: off unless
// PROGRAM_CLERK_OPENCODE_LOG names a file, a line each event with the process that ran it.
const tracerOf = env => {
  const file = env.PROGRAM_CLERK_OPENCODE_LOG;
  if (!file) return () => {};
  return (what, detail = {}) => {
    try {
      const line = {at: new Date().toISOString(), pid: process.pid, what, ...detail};
      appendFileSync(file, `${JSON.stringify(line)}\n`);
    } catch {
      // the record is a convenience
    }
  };
};

/** The plugin OpenCode loads: `runNode` and the plugin's folder are given for the tests. */
export const createPlugin = ({
  root = ROOT,
  env = process.env,
  run = runNode,
  now = Date.now
} = {}) => {
  const trace = tracerOf(env);
  // The version whose entry OpenCode ran names the hooks' adapter.
  let harness = OPENCODE_2;
  const hook = (name, payload, opts = {}) =>
    run(posix.join(root, 'scripts', 'hooks', `${name}.mjs`), payload, {env, harness, ...opts});
  const skills = skillsIn(root);
  const agents = agentsIn(root);
  const url = mcpUrlOf(root);

  // A root session's folder, its start lines, and when it was last heard from.
  const sessions = new Map();
  // Whether a root session's turn, and its agents', have ended; undefined where its OpenCode can't say.
  let isIdle = async () => undefined;
  const besides = async id => {
    // One not heard from for longer holds no lease.
    const others = [...sessions]
      .filter(([other, {heard}]) => other !== id && now() - heard < HEARD_MS)
      .map(([other]) => other);
    const states = await Promise.all(
      others.map(async other => ({id: other, idle: await isIdle(other)}))
    );
    return states.filter(({idle}) => idle !== undefined);
  };
  let failure = '';
  const noteFailure = result => {
    if (result.failed && !failure)
      failure = `[pc] Program Clerk's plugin could not run node (${result.failed}), so its hooks are off: no lease, no edit gate, and no start lines. Install Node 22 or later, then start OpenCode again.`;
    return result;
  };

  // `show` puts a text on the screen of the person whose session it is.
  const start = (id, cwd, show = async () => {}) => {
    const known = sessions.get(id);
    if (known) {
      known.heard = now();
      return known.lines;
    }
    const payload = {session_id: id, cwd};
    trace('start', {session: id, cwd});
    const lines = besides(id)
      .then(beside =>
        Promise.all(START_HOOKS.map(([name, ...args]) => hook(name, {...payload, beside}, {args})))
      )
      .then(results => {
        results.forEach(noteFailure);
        const answers = results.map(startOf);
        const screen = [failure && ON_SCREEN.noNode, ...answers.map(answer => answer.screen)]
          .filter(Boolean)
          .join('\n\n');
        if (screen)
          show(id, screen).then(
            () => trace('shown', {session: id, screen}),
            error => trace('not shown', {session: id, error: String(error?.message ?? error)})
          );
        const text = answers
          .map(answer => answer.context)
          .join('')
          .trim();
        return [failure, text].filter(Boolean).join('\n');
      });
    remember(sessions, id, {cwd, lines, heard: now()});
    hook('key-renew', payload, {background: true}).then(noteFailure);
    hook('digest-prepare', payload, {background: true}).then(noteFailure);
    return lines;
  };

  const end = id => {
    const known = sessions.get(id);
    sessions.delete(id);
    if (known) hook('lease-release', {session_id: id, cwd: known.cwd}, {background: true});
  };
  const endAll = () => [...sessions.keys()].forEach(end);

  // The payload of a hook about session `id`, whose root is `place.root`.
  const payloadOf = (id, place, extra) => ({
    session_id: place.root,
    ...(place.root === id ? {} : {agent_id: id}),
    cwd: place.cwd,
    ...extra
  });

  const gate = async (id, place, tool, targets) => {
    if (!targets.length) return null;
    await start(place.root, sessions.get(place.root)?.cwd ?? place.cwd);
    const beside = await besides(place.root);
    const answer = noteFailure(
      await hook(
        'lease-gate',
        payloadOf(id, place, {tool_name: tool, beside, editTargets: targets})
      )
    );
    trace('gate', {session: place.root, agent: id, targets, code: answer.code ?? answer.failed});
    return answer.code === 2 ? answer.stdout.trim() : null;
  };

  const afterTool = async (id, place, tool) => {
    await start(place.root, sessions.get(place.root)?.cwd ?? place.cwd);
    const answer = noteFailure(await hook('after-tool', payloadOf(id, place, {tool_name: tool})));
    return answer.stdout?.trim() ?? '';
  };

  // A skill's folder, or a file of one, which an agent reads by itself.
  const ours = posix.join(root, 'skills', '/');
  const isOurs = path => typeof path === 'string' && unixOf(path).startsWith(ours);

  const scripts = posix.join(root, 'scripts', '/');
  const runsScript = command => typeof command === 'string' && unixOf(command).includes(scripts);

  // OpenCode 1: the sessions at work, each with its root.
  const working = new Map();
  // OpenCode 2: a session's root and its own folder.
  const places = new Map();
  // OpenCode 2: when its terminal had kept the line of the last message typed, in whatever folder.
  let typedAt;

  const server = async input => {
    harness = OPENCODE_1;
    isIdle = async id => ![...working.values()].includes(id);
    const home = typeof input?.directory === 'string' ? unixOf(input.directory) : '';
    trace('server', {home, url: env.PROGRAM_CLERK_URL ?? ''});
    const show = async (_, message) => input.client.tui.showToast({body: toastOf(message)});
    // A session's root, itself for a person's.
    const roots = new Map();
    const rootOf = async id => {
      if (roots.has(id)) return roots.get(id);
      let info = null;
      try {
        ({data: info} = await input.client.session.get({path: {id}}));
      } catch {
        // one that OpenCode cannot find stands for itself
      }
      return remember(roots, id, info?.parentID ? await rootOf(info.parentID) : id);
    };
    const placeOf = async id => {
      const root = await rootOf(id);
      return {root, cwd: sessions.get(root)?.cwd ?? home};
    };
    return {
      config: async cfg => {
        if (cfg && typeof cfg === 'object') configure(cfg, {root, skills, agents, url});
      },
      event: async ({event} = {}) => {
        if (event?.type === 'session.status') {
          const {sessionID, status} = event.properties;
          if (status.type === 'idle') {
            working.delete(sessionID);
            return;
          }
          remember(working, sessionID, sessionID);
          const root = await rootOf(sessionID);
          // Its turn can end while its root is looked up.
          if (working.has(sessionID)) working.set(sessionID, root);
          return;
        }
        const info = event?.properties?.info;
        if (typeof info?.id !== 'string') return;
        if (event.type === 'session.deleted') {
          if (!info.parentID) end(info.id);
          return;
        }
        if (info.parentID) {
          remember(roots, info.id, await rootOf(info.parentID));
          return;
        }
        if (event.type !== 'session.created') return;
        remember(roots, info.id, info.id);
        start(info.id, typeof info.directory === 'string' ? unixOf(info.directory) : home, show);
      },
      'experimental.chat.system.transform': async (i, o) => {
        if (!i?.sessionID || !Array.isArray(o?.system)) return;
        const {root: own, cwd} = await placeOf(i.sessionID);
        if (own !== i.sessionID) return;
        const lines = await start(i.sessionID, cwd, show);
        if (lines) o.system.push(lines);
      },
      'tool.execute.before': async (i, o) => {
        const args = o?.args ?? {};
        if (i?.tool === 'bash' && runsScript(args.command) && !(args.timeout >= SCRIPT_TIMEOUT_MS))
          args.timeout = SCRIPT_TIMEOUT_MS;
        if (!i?.sessionID || !EDIT_TOOLS.has(i.tool)) return;
        const place = await placeOf(i.sessionID);
        const targets =
          i.tool === 'apply_patch'
            ? patchTargets(args.patchText, place.cwd)
            : [args.filePath]
                .filter(path => typeof path === 'string' && path)
                .map(path => within(place.cwd, path));
        const refusal = await gate(i.sessionID, place, i.tool, targets);
        if (refusal) throw new Error(refusal);
      },
      'tool.execute.after': async (i, o) => {
        const path =
          i?.tool === 'skill' ? o?.metadata?.dir : i?.tool === 'read' && i.args?.filePath;
        if (isOurs(path) && typeof o?.output === 'string') o.output = withFolder(o.output, root);
        if (!i?.sessionID) return;
        const text = await afterTool(i.sessionID, await placeOf(i.sessionID), i.tool);
        if (text && typeof o?.output === 'string') o.output += `\n\n${text}`;
      },
      'command.execute.before': async (i, o) => {
        const line = `/${i?.command} ${i?.arguments ?? ''}`.trim();
        for (const part of o?.parts ?? [])
          if (part.type === 'text') part.metadata = withLine(part.metadata, line);
      },
      'shell.env': async (i, o) => {
        if (i?.sessionID && o?.env) o.env.OPENCODE_SESSION_ID = await rootOf(i.sessionID);
      },
      dispose: async () => endAll()
    };
  };

  const setup = async ctx => {
    if (!ctx?.tool?.hook || !ctx.event || !ctx.session?.hook || !ctx.permission?.hook)
      return undefined;
    harness = OPENCODE_2;
    const home = unixOf(ctx.location?.directory ?? '');
    const published = new Set();
    typedAt ??= historyTime(env);
    // The command that made a message, as typed. The terminal keeps a line before it sends the message, so
    // one kept since the last message is this one's. An app keeps none, and a program's names no agents.
    const commandOf = ({text, agents}) => {
      if (!Array.isArray(agents)) return undefined;
      const at = historyTime(env);
      if (at === typedAt) return undefined;
      typedAt = at;
      const line = historyOf(env).at(-1);
      return line?.startsWith('/') && line !== text.trim() ? line : undefined;
    };
    // A session keeps the start of its last turn and the end of the last one that ended.
    isIdle = async id => {
      const agents = [...places.keys()].filter(
        other => other !== id && places.get(other).root === id
      );
      const [own, ...theirs] = await Promise.all(
        [id, ...agents].map(sessionID =>
          ctx.session.get({sessionID}).then(
            info => info.time,
            () => undefined
          )
        )
      );
      if (own?.busy === undefined) return undefined;
      return [own, ...theirs].every(time => time?.busy === undefined || time.idle >= time.busy);
    };
    const placeOf = async id => {
      const known = places.get(id);
      if (known) return known;
      let info = null;
      try {
        info = await ctx.session.get({sessionID: id});
      } catch {
        // the location's folder, as for a session OpenCode cannot find
      }
      const dir = info?.location?.directory;
      let cwd = home;
      if (typeof dir === 'string')
        cwd = info.subpath ? posix.join(unixOf(dir), unixOf(info.subpath)) : unixOf(dir);
      const root = info?.parentID ? (await placeOf(info.parentID)).root : id;
      return remember(places, id, {root, cwd});
    };
    let screen;
    const show = async (sessionID, message) => screen.events.emit('show', {sessionID, message});
    // The start lines go to the root session's instructions once a plugin's load.
    const ensure = async id => {
      const place = await placeOf(id);
      if (place.root !== id) return place;
      const lines = await start(id, place.cwd, show);
      if (lines && !published.has(id)) {
        published.add(id);
        if (published.size > SESSIONS_KEPT) published.delete(published.values().next().value);
        await ctx.session.instructions?.entry
          ?.put({sessionID: id, key: LINES_KEY, value: lines})
          .catch(() => published.delete(id));
      }
      return place;
    };

    trace('setup', {home, url: env.PROGRAM_CLERK_URL ?? ''});
    // Each apart, so one this OpenCode refuses leaves the others on.
    const register = async (name, add) => {
      try {
        await add();
        trace('registered', {name});
      } catch (error) {
        trace('not registered', {name, error: String(error?.message ?? error)});
      }
    };
    // A transform's editor runs at each reload, after `register` returned.
    const editing = (name, edit) => editor => {
      try {
        edit(editor);
      } catch (error) {
        trace('not edited', {name, error: String(error?.message ?? error)});
      }
    };

    await register('screen', async () => {
      screen = await ctx.rpc.register(SCREEN_RPC, {});
    });
    await register('prompt', () =>
      ctx.session.hook('prompt', async event => {
        const line = commandOf(event.prompt);
        if (line) event.metadata = withLine(event.metadata, line);
        await ensure(event.sessionID).catch(() => {});
      })
    );
    await register('execute.before', () =>
      ctx.tool.hook('execute.before', async event => {
        await ensure(event.sessionID).catch(() => {});
      })
    );
    await register('evaluate', () =>
      ctx.permission.hook('evaluate', async event => {
        if (event.action !== 'edit') return;
        const place = await ensure(event.sessionID);
        const targets = event.resources.map(r => within(home || place.cwd, r));
        const refusal = await gate(event.sessionID, place, 'edit', targets);
        if (refusal) {
          event.effect = 'deny';
          event.message = refusal;
        }
      })
    );
    await register('execute.after', () =>
      ctx.tool.hook('execute.after', async event => {
        if (event.status !== 'completed') return;
        if (event.tool === 'read' && isOurs(event.input?.path))
          event.result = changed(event.result, text => withFolder(text, root));
        const text = await afterTool(event.sessionID, await ensure(event.sessionID), event.tool);
        if (text) event.result = withText(event.result, text);
      })
    );
    const unloaded = new AbortController();
    await register('deleted', () => {
      const events = ctx.event.subscribe({
        types: ['session.deleted'],
        signal: unloaded.signal
      });
      const listen = async () => {
        for await (const {data} of events) end(data.sessionID);
      };
      listen().catch(error => trace('not listening', {error: String(error?.message ?? error)}));
    });
    await register('skills', () =>
      ctx.skill.transform(
        editing('skills', editor => {
          for (const skill of skills) if (!editor.get(skill.id)) editor.add(skill);
        })
      )
    );
    await register('commands', () =>
      ctx.command.transform(
        editing('commands', editor => {
          for (const skill of skills.filter(s => COMMANDS.includes(s.name)))
            editor.add({
              name: skill.name,
              description: skill.description,
              execute: async ({sessionID, prompt, delivery}) => {
                await ctx.session.prompt({
                  ...prompt,
                  sessionID,
                  text: commandText(skill.name, prompt?.text),
                  delivery
                });
              }
            });
        })
      )
    );
    await register('agents', () =>
      ctx.agent.transform(
        editing('agents', editor => {
          for (const {id, description, prompt, tools, unnamed} of agents)
            editor.update(id, agent => {
              Object.assign(agent, {mode: 'subagent', hidden: true});
              agent.description ??= description;
              agent.system ??= prompt;
              // After OpenCode's own rule that allows all, and before the person's, which stand.
              const at = agent.permissions.findIndex(({action}) => action === '*') + 1;
              const rule = effect => action => ({action, resource: '*', effect});
              agent.permissions.splice(
                at,
                0,
                ...[...unnamed, accountTool('*')].map(rule('deny')),
                ...tools.map(accountTool).map(rule('allow'))
              );
            });
        })
      )
    );
    if (url)
      await register('mcp', () =>
        ctx.mcp.transform(
          editing('mcp', editor => {
            if (!editor.get(MCP_NAME)) editor.set(MCP_NAME, {type: 'remote', url});
          })
        )
      );
    return () => {
      unloaded.abort();
      endAll();
    };
  };

  return {id: 'program-clerk', server, setup};
};
