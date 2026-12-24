// The syntax and the one import are `needs.mjs`'s: the brief itself doesn't load on an old Node.js.

import {oldNodeAnswer} from '../lib/needs.mjs';

import('../lib/brief-run.mjs')
  .then(brief => brief.run())
  .catch(() => {
    process.stdout.write(oldNodeAnswer());
  });
