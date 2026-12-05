// The forge layer: which forge and repository a checkout's remote names, and which hosts are a
// GitHub Enterprise Server, from the project's trackers or the person's own `gh` login.

import test from 'tape-six';
import {
  forge,
  hostOfRemote,
  serverHostsOf
} from '../plugins/program-clerk/scripts/lib/forges/github.mjs';
import {forgeOfRemote} from '../plugins/program-clerk/scripts/lib/forges/index.mjs';

const SERVER = 'github.example.com';

test('github.com and GHE.com are known from the address, an Enterprise Server only when told', t => {
  t.deepEqual(forge.repoOf('git@github.com:Owner/Repo.git'), {
    host: 'github.com',
    path: 'Owner/Repo'
  });
  t.deepEqual(forge.repoOf('https://github.com/Owner/Repo'), {
    host: 'github.com',
    path: 'Owner/Repo'
  });
  t.deepEqual(
    forge.repoOf('acme@acme.ghe.com:Owner/Repo.git'),
    {host: 'acme.ghe.com', path: 'Owner/Repo'},
    "GHE.com's SSH form, with no git@"
  );
  t.deepEqual(forge.repoOf('https://acme.ghe.com/Owner/Repo.git'), {
    host: 'acme.ghe.com',
    path: 'Owner/Repo'
  });
  t.equal(forge.repoOf(`git@${SERVER}:team/app.git`), null, 'an unknown host is no guess');
  t.deepEqual(forge.repoOf(`git@${SERVER}:team/app.git`, {servers: new Set([SERVER])}), {
    host: SERVER,
    path: 'team/app',
    server: true
  });
  t.deepEqual(
    forge.repoOf(`ssh://git@${SERVER}:2222/team/app.git`, {servers: new Set([SERVER])}),
    {host: SERVER, path: 'team/app', server: true},
    'with a port'
  );
  t.equal(forge.repoOf('git@gitlab.com:group/sub/app.git'), null, 'another forge');
  t.equal(hostOfRemote(`https://${SERVER.toUpperCase()}/team/app`), SERVER);
  t.equal(forgeOfRemote('git@github.com:o/r.git').forge.kind, 'github');
  t.equal(forgeOfRemote(`git@${SERVER}:team/app.git`), null);
  t.equal(
    forgeOfRemote(`git@${SERVER}:team/app.git`, {servers: new Set([SERVER])}).path,
    'team/app'
  );
});

test("an Enterprise Server host comes from the trackers or the person's gh login", async t => {
  const asked = [];
  const gh = answer => async args => {
    asked.push(args.join(' '));
    return answer;
  };
  const none = {trackers: []};
  t.deepEqual([...(await serverHostsOf('git@github.com:o/r.git', none, gh({code: 0})))], []);
  t.deepEqual([...(await serverHostsOf('git@acme.ghe.com:o/r.git', none, gh({code: 0})))], []);
  t.deepEqual(asked, [], 'github.com and GHE.com need no question');
  const declared = {trackers: [{kind: 'github', ref: 'team/app', host: SERVER}]};
  t.deepEqual(
    [...(await serverHostsOf(`git@${SERVER}:team/app.git`, declared, gh({code: 1})))],
    [SERVER]
  );
  t.deepEqual(asked, [], 'a declared host needs no question either');
  t.deepEqual(
    [...(await serverHostsOf(`git@${SERVER}:team/app.git`, none, gh({code: 0})))],
    [SERVER]
  );
  t.deepEqual(asked, [`auth status --hostname ${SERVER}`], "the person's login names it");
  t.deepEqual([...(await serverHostsOf(`git@${SERVER}:team/app.git`, none, gh({code: 1})))], []);
});
