import test from 'tape-six';
import {forge as github} from '../plugins/program-clerk/scripts/lib/forges/github.mjs';
import {forge as gitlab} from '../plugins/program-clerk/scripts/lib/forges/gitlab.mjs';
import {
  forgeOf,
  forgeOfRemote,
  placeRemote
} from '../plugins/program-clerk/scripts/lib/forges/index.mjs';
import {remoteOf} from '../plugins/program-clerk/scripts/lib/forges/remote.mjs';
import {instanceOf, saveForgeToken} from '../plugins/program-clerk/scripts/lib/forge-tokens.mjs';
import {removeAll, scratch} from './helpers.mjs';

const SERVER = 'github.example.com';
const SELF = 'gitlab.example.com';

test("a remote's host and whole path, in every form git takes", t => {
  t.deepEqual(remoteOf('git@gitlab.com:group/sub/shop.git'), {
    host: 'gitlab.com',
    path: 'group/sub/shop'
  });
  t.deepEqual(remoteOf(`https://${SELF.toUpperCase()}/a/b/c/d`), {host: SELF, path: 'a/b/c/d'});
  t.deepEqual(remoteOf('ssh://git@host:2222/team/app.git/'), {host: 'host', path: 'team/app'});
  t.deepEqual(remoteOf('https://host/o/r.github.io.git'), {host: 'host', path: 'o/r.github.io'});
  t.equal(remoteOf('not a remote'), null);
});

test('github.com and GHE.com are known from the address, an Enterprise Server only when told', t => {
  t.deepEqual(github.repoOf('git@github.com:Owner/Repo.git'), {
    host: 'github.com',
    path: 'Owner/Repo'
  });
  for (const url of [
    'https://github.com/Owner/Repo',
    'https://github.com/Owner/Repo/',
    'https://user@github.com/Owner/Repo',
    'git+https://github.com/Owner/Repo.git',
    'git://github.com/Owner/Repo.git',
    'ssh://git@github.com/Owner/Repo.git',
    'ssh://git@github.com:22/Owner/Repo.git',
    'https://GitHub.com/Owner/Repo.git',
    'github.com:Owner/Repo.git',
    'https://github.com:443/Owner/Repo',
    '  git@github.com:Owner/Repo.git\n'
  ])
    t.deepEqual(github.repoOf(url), {host: 'github.com', path: 'Owner/Repo'}, url);
  t.equal(github.repoOf('https://github.com/Owner/Repo/tree/main'), null, 'a page of one');
  t.equal(github.repoOf(''), null);
  t.equal(github.repoOf(undefined), null);
  t.deepEqual(
    github.repoOf('acme@acme.ghe.com:Owner/Repo.git'),
    {host: 'acme.ghe.com', path: 'Owner/Repo'},
    "GHE.com's SSH form, with no git@"
  );
  t.deepEqual(github.repoOf('https://acme.ghe.com/Owner/Repo.git'), {
    host: 'acme.ghe.com',
    path: 'Owner/Repo'
  });
  t.equal(github.repoOf(`git@${SERVER}:team/app.git`), null, 'an unknown host is no guess');
  t.deepEqual(github.repoOf(`git@${SERVER}:team/app.git`, {servers: new Set([SERVER])}), {
    host: SERVER,
    path: 'team/app',
    server: true
  });
  t.deepEqual(
    github.repoOf(`ssh://git@${SERVER}:2222/team/app.git`, {servers: new Set([SERVER])}),
    {host: SERVER, path: 'team/app', server: true},
    'with a port'
  );
  t.equal(github.repoOf('git@gitlab.com:group/sub/app.git'), null, 'another forge');
  t.equal(
    github.repoOf(`git@${SERVER}:group/sub/app.git`, {servers: new Set([SERVER])}),
    null,
    'GitHub has no nested groups'
  );
});

test('gitlab.com is known from the address with its groups, a self-managed host only when told', t => {
  t.deepEqual(gitlab.repoOf('git@gitlab.com:group/sub/shop.git'), {
    host: 'gitlab.com',
    path: 'group/sub/shop'
  });
  t.equal(gitlab.repoOf(`git@${SELF}:group/shop.git`), null);
  t.deepEqual(gitlab.repoOf(`git@${SELF}:group/shop.git`, {servers: new Set([SELF])}), {
    host: SELF,
    path: 'group/shop',
    server: true
  });
  t.equal(gitlab.repoOf('git@github.com:o/r.git'), null);
  t.equal(forgeOfRemote('git@github.com:o/r.git').forge.kind, 'github');
  t.equal(forgeOfRemote('https://gitlab.com/group/sub/shop').forge.kind, 'gitlab');
  t.equal(forgeOfRemote(`git@${SELF}:group/shop.git`), null);
  t.equal(
    forgeOfRemote(`git@${SELF}:group/shop.git`, {servers: {gitlab: new Set([SELF])}}).forge.kind,
    'gitlab'
  );
  t.equal(forgeOf('gitlab').cli, 'glab');
  t.equal(forgeOf('bitbucket').kind, 'github', 'a kind with no adapter names GitHub');
});

test("a self-hosted host is placed by the trackers, then by the person's CLI logins", async t => {
  const home = scratch();
  try {
    const asked = [];
    const cli = (gh, glab) => ({
      gh: async args => (asked.push(`gh ${args.join(' ')}`), {code: gh}),
      glab: async args => (asked.push(`glab ${args.join(' ')}`), {code: glab}),
      gt: async args => (asked.push(`gt ${args.join(' ')}`), {code: 1, out: '', err: ''}),
      env: {XDG_STATE_HOME: home}
    });
    const none = {trackers: []};
    t.equal((await placeRemote('git@github.com:o/r.git', none, cli(0, 0))).forge.kind, 'github');
    t.equal((await placeRemote('git@acme.ghe.com:o/r.git', none, cli(0, 0))).forge.kind, 'github');
    t.equal((await placeRemote('git@gitlab.com:g/p.git', none, cli(0, 0))).forge.kind, 'gitlab');
    t.deepEqual(asked, [], 'a host known from its address needs no question');

    const declared = {trackers: [{kind: 'gitlab', ref: 'group/shop', host: SELF}]};
    const placed = await placeRemote(`git@${SELF}:group/shop.git`, declared, cli(0, 1));
    t.deepEqual([placed.forge.kind, placed.path, placed.server], ['gitlab', 'group/shop', true]);
    t.deepEqual(asked, [], 'a declared host needs no question either');

    t.equal(
      (await placeRemote(`git@${SERVER}:team/app.git`, none, cli(0, 1))).forge.kind,
      'github'
    );
    t.deepEqual(asked, [`gh auth status --hostname ${SERVER}`], "the person's gh login names it");
    asked.length = 0;
    t.equal(
      (await placeRemote(`git@${SELF}:group/shop.git`, none, cli(1, 0))).forge.kind,
      'gitlab'
    );
    t.deepEqual(
      asked,
      [`gh auth status --hostname ${SELF}`, `glab auth status --hostname ${SELF}`],
      "then glab's"
    );
    asked.length = 0;
    t.equal(await placeRemote(`git@${SELF}:group/shop.git`, none, cli(1, 1)), null, 'no login');
    t.deepEqual(
      asked.map(line => line.split(' ')[0]),
      ['gh', 'glab', 'gt'],
      'once each CLI has said so'
    );
    t.equal(await placeRemote('', none, cli(0, 0)), null, 'no remote');
  } finally {
    removeAll(home);
  }
});

test('Codeberg is known from its address, a Forgejo host by its saved token before any CLI', async t => {
  t.equal(forgeOfRemote('https://codeberg.org/o/r.git').forge.kind, 'forgejo');
  t.equal(forgeOfRemote('git@codeberg.org:group/sub/r.git'), null, 'Forgejo has no nested groups');
  const home = scratch();
  try {
    const env = {XDG_STATE_HOME: home};
    const asked = [];
    const cli = {
      gh: async args => (asked.push(args.join(' ')), {code: 1}),
      glab: async args => (asked.push(args.join(' ')), {code: 1}),
      gt: async args => (asked.push(args.join(' ')), {code: 1, out: '', err: ''}),
      env
    };
    t.equal(await placeRemote('git@git.example.com:o/r.git', {trackers: []}, cli), null);
    t.equal(asked.length, 3, 'with no token, each CLI is asked');
    asked.length = 0;
    saveForgeToken(instanceOf('http://git.example.com:3000'), 'fixture', env);
    const placed = await placeRemote('git@git.example.com:o/r.git', {trackers: []}, cli);
    t.deepEqual(
      [placed.forge.kind, placed.host, placed.path],
      ['forgejo', 'git.example.com', 'o/r']
    );
    t.deepEqual(asked, [], 'a saved token places the host with no process started');
    const declared = {trackers: [{kind: 'forgejo', ref: 'o/r', host: 'forge.example.org'}]};
    t.equal(
      (await placeRemote('https://forge.example.org/o/r', declared, cli)).forge.kind,
      'forgejo'
    );
    const line = forgeOf('forgejo').loginLine('missing', 'git.example.com');
    t.matchString(line, /^Forgejo git\.example\.com was not read: no token is saved for it\./);
    t.matchString(line, /forge\.mjs" token set git\.example\.com`\.$/);
    t.matchString(
      forgeOf('forgejo').loginLine('signed-out', 'h'),
      /^h refused the token saved for it/
    );
  } finally {
    removeAll(home);
  }
});

test('gitea.com is known from its address, a Gitea host by the instance gt keeps', async t => {
  t.equal(forgeOfRemote('https://gitea.com/o/r.git').forge.kind, 'gitea');
  const self = 'http://git.example.com:3000';
  const cli = {
    gh: async () => ({code: 1}),
    glab: async () => ({code: 1}),
    gt: async args =>
      args.includes('--json')
        ? {code: 0, out: JSON.stringify([{host: self, active: true}]), err: ''}
        : {code: 0, out: '', err: ''},
    env: {XDG_STATE_HOME: '/nonexistent-state'}
  };
  const placed = await placeRemote('git@git.example.com:o/r.git', {trackers: []}, cli);
  t.deepEqual([placed.forge.kind, placed.host, placed.path], ['gitea', 'git.example.com', 'o/r']);
  t.equal(
    forgeOf('gitea').loginLine('signed-out', 'git.example.com'),
    'gt has no valid login for git.example.com on this machine: run `gt auth login --host git.example.com`.'
  );
});
