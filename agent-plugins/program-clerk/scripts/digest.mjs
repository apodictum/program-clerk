//   node digest.mjs [project] [--wait]    --wait reads the forge with no time limit

import {argsOf} from './lib/common.mjs';
import {digestRun} from './lib/digest-run.mjs';

const {
  _: [project],
  wait = false
} = argsOf(process.argv.slice(2), ['wait']);
try {
  const {digest} = await digestRun({project, wait});
  process.stdout.write(`${digest}\n`);
} catch (err) {
  process.stderr.write(`${err.message}\n`);
  process.exitCode = 1;
}
