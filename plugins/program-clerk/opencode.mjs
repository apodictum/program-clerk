// OpenCode's entry, named by the repository's package.json. A default export alone: OpenCode 1 loads
// every function a plugin module exports as a plugin of its own.

import {createPlugin} from './scripts/lib/opencode.mjs';

export default createPlugin();
