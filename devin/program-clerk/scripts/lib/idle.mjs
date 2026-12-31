// Whether a session that this one didn't start is at work, by what its agent keeps of it on this machine.

import {isIdle as antigravity} from './sessions/antigravity.mjs';
import {isIdle as codex} from './sessions/codex.mjs';
import {isIdle as copilot} from './sessions/copilot.mjs';
import {isIdle as devin} from './sessions/devin.mjs';
import {isIdle as goose} from './sessions/goose.mjs';
import {isIdle as grok} from './sessions/grok.mjs';
import {isIdle as kiro} from './sessions/kiro.mjs';

const BY_HARNESS = {antigravity, codex, copilot, devin, goose, grok, 'agent-plugins': kiro};

/** True, false, or undefined where nothing says; `harness` is an adapter's name. */
export const isIdle = (harness, id, env = process.env) => {
  try {
    return BY_HARNESS[harness]?.(id, env);
  } catch {
    // A form that its reader doesn't know: thrown on, it would end the gate, which then lets the edit through.
    return undefined;
  }
};
