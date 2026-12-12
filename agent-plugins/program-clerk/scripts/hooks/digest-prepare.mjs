// SessionStart, in the background: collects the forge ahead of a `/pickup`, and advances no
// baseline.

import {SESSION_ID, readPayload} from '../lib/common.mjs';
import {prepareCollection} from '../lib/digest-run.mjs';

const payload = readPayload();
const session = typeof payload.session_id === 'string' ? payload.session_id : '';
if (!payload.agent_id && SESSION_ID.test(session) && payload.cwd) {
  await prepareCollection({cwd: payload.cwd, session}).catch(() => {});
}
