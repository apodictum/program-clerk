// What a script was started with. A TypeError names what it doesn't take, with how it is used.

const camel = name => name.replace(/-(\w)/g, (_, letter) => letter.toUpperCase());

export const asksHelp = argv => argv.some(arg => arg === '--help' || arg === '-h');

/**
 * The options by their camelCase names, and the bare words in `_`. `values` take one, as
 * `--name value` or `--name=value`, `flags` none, and `either` one after an equals sign or none;
 * `words` is the most bare words, and `text` the place of one that is any text, such as a title: with
 * a space in it, it may start as an option does.
 */
export const argsOf = (argv, {words = 0, text, values = [], flags = [], either = [], usage}) => {
  const refuse = why => {
    throw new TypeError(`${why}\n${usage}`);
  };
  const known = new Set([...values, ...flags, ...either].map(name => `--${name}`));
  const opts = {_: []};
  for (let i = 0; i < argv.length; ++i) {
    const arg = argv[i];
    const at = arg.indexOf('=');
    const option = at < 0 ? arg : arg.slice(0, at);
    const isText = opts._.length === text && /\s/.test(arg) && !known.has(option);
    if (isText || !arg.startsWith('--')) {
      if (opts._.length >= words) refuse(`unexpected argument: ${arg}`);
      opts._.push(arg);
      continue;
    }
    if (!known.has(option)) refuse(`unknown option: ${option}`);
    const name = option.slice(2);
    let value = at < 0 ? undefined : arg.slice(at + 1);
    if (flags.includes(name)) {
      if (value !== undefined) refuse(`${option} takes no value`);
      value = true;
    } else if (either.includes(name)) value ??= true;
    // The next word is the value, a text that looks like an option too, but not an option.
    else if (value === undefined && !known.has(argv[i + 1]?.split('=')[0])) value = argv[++i];
    if (!value) refuse(`${option} needs a value`);
    opts[camel(name)] = value;
  }
  return opts;
};

/** `{command, opts}`: the first word, and what that command takes of the rest. */
export const commandOf = ([command, ...rest], commands, usage) => {
  if (command === undefined) throw new TypeError(usage);
  if (!Object.hasOwn(commands, command))
    throw new TypeError(`unknown command: ${command}\n${usage}`);
  return {command, opts: argsOf(rest, {...commands[command], usage})};
};
