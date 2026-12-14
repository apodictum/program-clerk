// OpenCode 1 calls `setup` too, with a context that has no `tool` or `event` domain, where it does
// nothing. Fails open: a hook that cannot run or runs out of time changes nothing, and a missing
// `node` is said once in a session's start lines.

import {spawn} from 'node:child_process';
import {appendFileSync, readFileSync, readdirSync} from 'node:fs';
import {isAbsolute, posix} from 'node:path';
import {fileURLToPath} from 'node:url';
import {patchedPaths} from './patch.mjs';
import {wholeListAddress} from './skill-tools.mjs';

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
const MCP_NAME = 'program-clerk';
const LINES_KEY = 'program-clerk';
// The agents a skill starts, from the files Claude Code's are made of, hidden from the person's menus.
const AGENTS = ['reflect'];
// The skills a person starts by name. `sweep` is left out until its agents run in OpenCode, and the
// agents load the rest by themselves.
const COMMANDS = ['pickup', 'wrap', 'pc', 'ingest'];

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

export const skillOf = text => {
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
    if (name) skills.push({id: name, name, description, path, content: body});
  }
  return skills;
};

/** The agents of `AGENTS`, by the names the skills give them. */
export const agentsIn = root =>
  AGENTS.flatMap(name => {
    try {
      const {description, body} = skillOf(
        readFileSync(posix.join(root, 'agents', `${name}.md`), 'utf8')
      );
      return [{id: `program-clerk:${name}`, description, prompt: body.trim()}];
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

// Each only where the person's own configuration has none of that name. OpenCode 1 registers an
// OAuth client only dynamically, which the account system doesn't take, so its tools go through the
// bridge; and it sends every tool with every request, so it asks for `core` and the skills' tools
// alone, each described in a line.
const configure = (cfg, {root, skills, agents, url}) => {
  cfg.skills = {...cfg.skills, paths: [...(cfg.skills?.paths ?? []), posix.join(root, 'skills')]};
  const commands = {};
  for (const skill of skills.filter(s => COMMANDS.includes(s.name)))
    commands[skill.name] = {
      template: commandText(skill.name, '$ARGUMENTS'),
      description: skill.description
    };
  cfg.command = {...commands, ...cfg.command};
  cfg.agent = {...cfg.agent};
  for (const {id, description, prompt} of agents)
    cfg.agent[id] = {description, prompt, mode: 'subagent', hidden: true, ...cfg.agent[id]};
  if (url)
    cfg.mcp = {
      [MCP_NAME]: {
        type: 'local',
        command: [
          'node',
          posix.join(root, 'scripts', 'mcp-bridge.mjs'),
          OPENCODE_1,
          wholeListAddress(url)
        ]
      },
      ...cfg.mcp
    };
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
export const createPlugin = ({root = ROOT, env = process.env, run = runNode} = {}) => {
  const trace = tracerOf(env);
  // The version whose entry OpenCode ran names the hooks' adapter.
  let harness = OPENCODE_2;
  const hook = (name, payload, opts = {}) =>
    run(posix.join(root, 'scripts', 'hooks', `${name}.mjs`), payload, {env, harness, ...opts});
  const skills = skillsIn(root);
  const agents = agentsIn(root);
  const url = mcpUrlOf(root);

  // A root session's folder and its start lines; a child session's root, with its own folder.
  const sessions = new Map();
  let failure = '';
  const noteFailure = result => {
    if (result.failed && !failure)
      failure = `[pc] Program Clerk's plugin could not run node (${result.failed}), so its hooks are off: no lease, no edit gate, and no start lines. Install Node 22 or later, then start OpenCode again.`;
    return result;
  };

  const start = (id, cwd) => {
    const known = sessions.get(id);
    if (known) return known.lines;
    const payload = {session_id: id, cwd};
    trace('start', {session: id, cwd});
    const lines = Promise.all(
      START_HOOKS.map(([name, ...args]) => hook(name, payload, {args}))
    ).then(results => {
      results.forEach(noteFailure);
      const text = results
        .map(result => result.stdout ?? '')
        .join('')
        .trim();
      return [failure, text].filter(Boolean).join('\n');
    });
    remember(sessions, id, {cwd, lines});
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
    const answer = noteFailure(
      await hook('lease-gate', payloadOf(id, place, {tool_name: tool, editTargets: targets}))
    );
    trace('gate', {session: place.root, agent: id, targets, code: answer.code ?? answer.failed});
    return answer.code === 2 ? answer.stdout.trim() : null;
  };

  const afterTool = async (id, place, tool) => {
    await start(place.root, sessions.get(place.root)?.cwd ?? place.cwd);
    const answer = noteFailure(await hook('after-tool', payloadOf(id, place, {tool_name: tool})));
    return answer.stdout?.trim() ?? '';
  };

  const server = async input => {
    harness = OPENCODE_1;
    const home = typeof input?.directory === 'string' ? unixOf(input.directory) : '';
    trace('server', {home, url: env.PROGRAM_CLERK_URL ?? ''});
    const parents = new Map();
    const placeOf = id => {
      const root = parents.get(id) ?? id;
      return {root, cwd: sessions.get(root)?.cwd ?? home};
    };
    return {
      config: async cfg => {
        if (cfg && typeof cfg === 'object') configure(cfg, {root, skills, agents, url});
      },
      event: async ({event} = {}) => {
        const info = event?.properties?.info;
        if (typeof info?.id !== 'string') return;
        if (event.type === 'session.created') {
          if (info.parentID) remember(parents, info.id, placeOf(info.parentID).root);
          else start(info.id, typeof info.directory === 'string' ? unixOf(info.directory) : home);
        } else if (event.type === 'session.deleted' && !info.parentID) end(info.id);
      },
      'experimental.chat.system.transform': async (i, o) => {
        if (!i?.sessionID || parents.has(i.sessionID) || !Array.isArray(o?.system)) return;
        const lines = await start(i.sessionID, placeOf(i.sessionID).cwd);
        if (lines) o.system.push(lines);
      },
      'tool.execute.before': async (i, o) => {
        if (!i?.sessionID || !EDIT_TOOLS.has(i.tool)) return;
        const place = placeOf(i.sessionID);
        const args = o?.args ?? {};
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
        if (!i?.sessionID) return;
        const text = await afterTool(i.sessionID, placeOf(i.sessionID), i.tool);
        if (text && typeof o?.output === 'string') o.output += `\n\n${text}`;
      },
      'shell.env': async (i, o) => {
        if (i?.sessionID && o?.env) o.env.OPENCODE_SESSION_ID = placeOf(i.sessionID).root;
      },
      dispose: async () => endAll()
    };
  };

  const setup = async ctx => {
    if (!ctx?.tool?.hook || !ctx.event || !ctx.session?.hook || !ctx.permission?.hook)
      return undefined;
    harness = OPENCODE_2;
    const home = unixOf(ctx.location?.directory ?? '');
    const places = new Map();
    const published = new Set();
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
    // The start lines go to the root session's instructions once a plugin's load.
    const ensure = async id => {
      const place = await placeOf(id);
      if (place.root !== id) return place;
      const lines = await start(id, place.cwd);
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

    await register('prompt', () =>
      ctx.session.hook('prompt', async event => {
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
        const text = await afterTool(event.sessionID, await ensure(event.sessionID), event.tool);
        if (text) event.result = withText(event.result, text);
      })
    );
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
          for (const {id, description, prompt} of agents)
            editor.update(id, agent => {
              Object.assign(agent, {mode: 'subagent', hidden: true});
              agent.description ??= description;
              agent.system ??= prompt;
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
    return endAll;
  };

  return {id: 'program-clerk', server, setup};
};
