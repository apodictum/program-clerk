// Which model the agents a command starts run on.

import {sessionOf} from './common.mjs';
import {markedModel} from './lease.mjs';
import {readerOf} from './sessions/index.mjs';
import {readSettings} from './settings.mjs';

const MODEL = /^[A-Za-z0-9][\w.:/@-]*$/;
// The model the person's session runs on.
const CURRENT = 'current';

/**
 * The account's default model for a job on this harness, under `models`; '' for none. A model's name
 * means something in one harness only.
 */
export const modelOf = (settings, harness, job) => {
  const name = settings?.models?.[harness]?.[job];
  return typeof name === 'string' && MODEL.test(name) && name !== CURRENT ? name : '';
};

// `inherits`: the session starts the job's agents itself, so one given no model runs on its own.
const currentModel = ({reader, job, env, inherits}) => {
  if (inherits && !reader?.agentsModelOf(env, job)) return '';
  const [last] = [reader?.lastModelOf(env), markedModel(sessionOf(env), env)]
    .filter(Boolean)
    .toSorted((a, b) => (a.at < b.at ? 1 : -1));
  if (!last)
    throw new Error(
      "this session's model is not known before its first reply: send it a message first, or name a model with --model=NAME"
    );
  const name = reader?.agentModelOf(last.model);
  if (name) return name;
  throw new Error(
    `this session runs on ${last.model}, which no command can name for its agents: set ${reader?.agentsModel} to it, and leave --model out`
  );
};

/**
 * The model to start a job's agents with, and whose choice it is: the one named for the run, then the
 * person's own, then the account's default. The harness applies the person's own by itself, so that
 * one is ''. Where a call can't name one, the person's own alone counts.
 */
export const modelFor = async (ask, {harness, job, named, env, inherits = false}) => {
  const reader = readerOf(harness, env);
  const why = reader?.noModelInCall?.(env);
  if (why) {
    if (named !== undefined && named !== CURRENT) throw new Error(why);
    return {model: '', from: 'person'};
  }
  if (named === CURRENT)
    return {model: currentModel({reader, job, env, inherits}), from: 'command'};
  if (named !== undefined) {
    if (!MODEL.test(named)) throw new TypeError(`no model's name: "${named}"`);
    return {model: named, from: 'command'};
  }
  if (reader?.agentsModelOf(env, job)) return {model: '', from: 'person'};
  const model = modelOf((await readSettings(ask)) ?? {}, harness.name, job);
  return {model, from: model ? 'account' : 'person'};
};
