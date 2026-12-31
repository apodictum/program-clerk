// What the tests of the forges share: a stand-in for a forge's command line, and a state folder of their own.

import {removeAll, scratch} from './helpers.mjs';

export const cliOk = data => ({code: 0, out: JSON.stringify(data), err: ''});

/** `gh`'s answer with its headers; `next`, the path of the page after it. */
export const withHead = (data, next) => ({
  code: 0,
  out: `HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n${next ? `Link: <https://api.github.com/${next}>; rel="next"\r\n` : ''}\r\n${JSON.stringify(data)}`,
  err: ''
});

/**
 * A stand-in for `gh` or `glab`. A route is a path with no part that `params` matches, the parameters a read
 * adds as it pages or windows. It answers its data, or a function's answer to the whole path; any other
 * path gets `missing`.
 */
export const cliStub = (routes, {params, missing, auth = cliOk('')}) => {
  const calls = [];
  const cli = async args => {
    calls.push(args);
    if (args[0] === 'auth') return auth;
    const path = args[1] === 'graphql' ? 'graphql' : args.at(-1);
    const answer = routes[path.replace(params, '')];
    if (answer === undefined) return missing;
    if (typeof answer === 'function') return answer(path, args);
    return args[1] === '-i' ? withHead(answer) : cliOk(answer);
  };
  return {cli, calls};
};

/** Runs `body` with an environment whose state folder, where the forges' tokens are, is the test's own. */
export const withStateHome = async body => {
  const home = scratch();
  try {
    return await body({XDG_STATE_HOME: home});
  } finally {
    removeAll(home);
  }
};
