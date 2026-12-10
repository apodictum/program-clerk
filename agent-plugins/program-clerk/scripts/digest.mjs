// `/pickup`'s digest for the project of the checkout it runs in, or the project it names; `--wait`
// reads the forge with no time limit, as `/pc collect` asks:
//
//   node digest.mjs [project] [--wait]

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
