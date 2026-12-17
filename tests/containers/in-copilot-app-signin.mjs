// Inside copilot-app.sh's container, STAGE=signin: signs the app in by GitHub's device code, and keeps the
// sign-in on the volume.

import {setTimeout as sleep} from 'node:timers/promises';
import {accountsOf, keepSignIn, openApp} from './copilot-app-stage.mjs';

const CODE_LIVES_MS = 15 * 60_000;

const app = await openApp();
const {user_code: code, verification_uri: page} = await app.ask(
  {type: 'account_start_login'},
  'account_login_progress'
);
console.log(`\n  Open ${page}, and enter the code ${code}\n\nIt works for 15 minutes. Waiting.`);

let accounts = [];
for (const last = Date.now() + CODE_LIVES_MS; !accounts.length && Date.now() < last;) {
  await sleep(3000);
  accounts = await accountsOf(app);
}
// The app writes the account and its token a moment apart.
await sleep(5000);
await app.close();
if (accounts.length) {
  keepSignIn();
  console.log('Signed in, and kept on the volume pc-test-copilot-app-home. You are done here.');
} else console.log('No sign-in came before the code ran out: run this again for a new code.');
process.exit(accounts.length ? 0 : 1);
