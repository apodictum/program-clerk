import {argsOf, asksHelp} from './lib/args.mjs';
import {digestRun} from './lib/digest-run.mjs';

const USAGE = `usage: digest.mjs [<project>] [--wait]
--wait reads the forge with no time limit`;

try {
  const argv = process.argv.slice(2);
  if (asksHelp(argv)) process.stdout.write(`${USAGE}\n`);
  else {
    const {
      _: [project],
      wait = false
    } = argsOf(argv, {words: 1, flags: ['wait'], usage: USAGE});
    const {digest} = await digestRun({project, wait});
    process.stdout.write(`${digest}\n`);
  }
} catch (err) {
  process.stderr.write(`${err.message}\n`);
  process.exitCode = 1;
}
