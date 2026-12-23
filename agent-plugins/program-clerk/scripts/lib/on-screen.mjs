// What a start has for the person, in the few words a toast holds: what this session lacks until they act, and
// the next step. The whole line is in the agent's context. A suspended account's is the server's own text.

import {NODE_MIN} from './needs.mjs';

export const ON_SCREEN = {
  noKey: ({pairsByPrompt}) =>
    `This machine isn't paired with your account yet. ${pairsByPrompt ? 'Type /pc pair to pair it.' : 'Ask the agent how to pair it.'}`,
  refusedKey:
    "Your account refused this machine's key: it expired or was recalled. Ask the agent how to get a new one.",
  oldNode: `Node.js here is too old. Install version ${NODE_MIN} or later, then start a new session.`,
  noNode: `Node.js did not run. Install version ${NODE_MIN} or later, then start OpenCode again.`,
  noGit: "Git isn't on this machine's PATH. Install it, then start a new session.",
  atWork:
    'Another session is at work in this checkout. The agent can read, and its edits wait until that turn ends.',
  heldBySession: holder =>
    `Another session, ${holder}, holds this checkout, so edits here are refused. Ask the agent for the ways around it.`,
  heldByPerson: holder => `${holder} holds this checkout. Ask them before the agent edits here.`
};

/** The RPC by which OpenCode 2's server part of the plugin has its terminal part show a text. */
export const SCREEN_RPC = {
  id: 'program-clerk',
  methods: {},
  events: {
    show: {
      schema: {
        type: 'object',
        properties: {sessionID: {type: 'string'}, message: {type: 'string'}},
        required: ['sessionID', 'message'],
        additionalProperties: false
      }
    }
  }
};

/** The text in a line of the conversation, which has no title of its own to name the plugin. */
export const named = message => `Program Clerk: ${message}`;

export const toastOf = message => ({
  title: 'Program Clerk',
  message,
  variant: 'warning',
  duration: 20_000
});
