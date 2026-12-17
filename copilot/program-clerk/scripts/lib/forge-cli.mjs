// No line it prints holds a token.

import {argsOf, asksHelp} from './args.mjs';
import {
  forgeTokenHosts,
  forgeTokenOf,
  forgeTokensDirOf,
  instanceOf,
  removeForgeToken,
  saveForgeToken
} from './forge-tokens.mjs';
import {forgejoLogin} from './forgejo.mjs';
import {readHidden} from './key-cli.mjs';

const USAGE = 'usage: forge.mjs token set <host> | token show [<host>] | token remove <host>';
const TOKEN = /^\S+$/;

// What the instance says of the saved token, in a line that never holds it.
const verdictOf = async (host, {http, env}) => {
  try {
    const login = await forgejoLogin(host, {http, env});
    if (login.login) return `the token reads ${host} as ${login.login}`;
    return `${host} refused the token: ${login.message}`;
  } catch (err) {
    return `the token could not be checked: ${err.message}`;
  }
};

const hostOf = typed => {
  const instance = instanceOf(typed);
  if (instance === null)
    throw new TypeError(`${USAGE}\n<host> is a host name, or an http(s) address`);
  return instance;
};

export const run = async (
  argv,
  {
    env = process.env,
    out = line => console.log(line),
    stdin = process.stdin,
    ask = text => process.stderr.write(text),
    http = fetch
  } = {}
) => {
  if (asksHelp(argv)) {
    out(USAGE);
    return;
  }
  // No word is refused, since the refusal would print a token typed here.
  const [group, command, typed] = argsOf(argv, {words: Infinity, usage: USAGE})._;
  if (group !== 'token') throw new TypeError(USAGE);
  if (command === 'set' && typed) {
    const instance = hostOf(typed);
    const token = await readHidden(stdin, ask, `Token for ${instance.host} (hidden): `);
    if (!TOKEN.test(token)) throw new TypeError('a token is one word: copy it again from the page');
    const replaced = forgeTokenOf(instance.host, env) !== null;
    saveForgeToken(instance, token, env);
    out(
      `${replaced ? 'replaced' : 'saved'} the token for ${instance.url} in ${forgeTokensDirOf(env)}`
    );
    out(await verdictOf(instance.host, {http, env}));
    return;
  }
  if (command === 'show' && !typed) {
    const hosts = forgeTokenHosts(env);
    out(
      hosts.length
        ? `tokens saved for ${hosts.join(', ')} (${forgeTokensDirOf(env)})`
        : `no tokens saved (${forgeTokensDirOf(env)})`
    );
    return;
  }
  if (command === 'show') {
    const {host} = hostOf(typed);
    const saved = forgeTokenOf(host, env);
    if (saved === null) {
      out(`no token saved for ${host}`);
      return;
    }
    out(`a token is saved for ${saved.url}`);
    out(await verdictOf(host, {http, env}));
    return;
  }
  if (command === 'remove' && typed) {
    const {host} = hostOf(typed);
    out(
      removeForgeToken(host, env) ? `removed the token for ${host}` : `no token saved for ${host}`
    );
    return;
  }
  throw new TypeError(USAGE);
};
