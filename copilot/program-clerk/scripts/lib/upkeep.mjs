// A line of `/pickup`'s Upkeep section with nothing for the person to do is said once on a machine, and
// again when its symptom went away and came back.

import {join} from 'node:path';
import {connectionTag, fileSafe, readText, stateDir, writePrivate} from './common.mjs';
import {jsonOf} from './http.mjs';

// One small file a project.
const fileOf = (conn, project, env) =>
  join(stateDir(env), 'upkeep-said', `${connectionTag(conn)}-${fileSafe(project)}.json`);

/**
 * The `lines` to say now of `symptoms` (`upkeepLines`), null for a plan that was not read, and `keep`,
 * which marks them said once the digest that holds them is made.
 */
export const sayUpkeep = (conn, project, symptoms, env = process.env) => {
  if (symptoms === null) return {lines: [], keep: () => {}};
  const file = fileOf(conn, project, env);
  const kept = jsonOf(readText(file));
  const said = Array.isArray(kept) ? kept : [];
  const kinds = symptoms.flatMap(({once}) => once ?? []);
  return {
    lines: symptoms.filter(({once}) => !said.includes(once)).map(({text}) => text),
    keep: () => {
      if (kinds.join() !== said.join()) writePrivate(file, `${JSON.stringify(kinds)}\n`);
    }
  };
};
