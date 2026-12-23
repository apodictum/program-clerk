// The part of the plugin that OpenCode 2's terminal interface runs: it shows what the server's part has for the
// person, in the terminal that has the session open.

import {SCREEN_RPC, toastOf} from './scripts/lib/on-screen.mjs';

export default {
  id: 'program-clerk',
  setup: ({client, ui}) =>
    client.rpc(SCREEN_RPC).events.on('show', ({data: {sessionID, message}}) => {
      const route = ui.router.current();
      if (route.type === 'session' && route.sessionID === sessionID)
        ui.toast.show(toastOf(message));
    })
};
