// The syntax and the one import are `needs.mjs`'s: the brief itself doesn't load on an old Node.js.

import {oldNodeLine} from '../lib/needs.mjs';

import('../lib/brief-run.mjs')
  .then(brief => brief.run())
  .catch(() => {
    const line = oldNodeLine();
    if (!line) return;
    const hookSpecificOutput = {hookEventName: 'SessionStart', additionalContext: line};
    process.stdout.write(JSON.stringify({hookSpecificOutput}));
  });
