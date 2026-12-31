import {readdirSync, realpathSync} from 'node:fs';
import {join} from 'node:path';

/**
 * The files of `folder` whose name ends with one of `ends`, and with `deep` those of its subfolders, each
 * as `[name + its path there, its path]`. A folder that links lead to more than once is read once.
 */
export const markdownIn = (folder, name, {deep = false, ends = ['.md']} = {}) => {
  const files = [];
  const seen = new Set();
  const walk = inner => {
    let entries = [];
    try {
      const real = realpathSync(join(folder, inner));
      if (seen.has(real)) return;
      seen.add(real);
      entries = readdirSync(real, {withFileTypes: true});
    } catch {
      // none there, or a link to a file
    }
    for (const entry of entries) {
      const file = inner + entry.name;
      if (ends.some(end => file.endsWith(end))) files.push(file);
      else if (deep && !entry.isFile()) walk(`${file}/`);
    }
  };
  walk('');
  return files.toSorted().map(file => [name + file, join(folder, file)]);
};
