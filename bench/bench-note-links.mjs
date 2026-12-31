import {linksIn} from '../plugins/program-clerk/scripts/lib/wikilinks.mjs';

// Once in about 2 KB of plain lines: a link nothing ends, with and without an alias, and a fence
// that holds another.
const LINE = 'The session read the log and wrote the note, then it ran every check again.\n';
const PART = `${LINE.repeat(26)}see [[topics/a and [[topics/b|the other\n\n\`\`\`\`md\n\`\`\`\n\`\`\`\`\n`;

export const params = [64, 128, 256, 512, 1024];

export default kilobytes => {
  const note = PART.repeat(Math.ceil((kilobytes * 1024) / PART.length));
  return {
    "a note's links": n => {
      let found = 0;
      for (let i = 0; i < n; ++i) found += linksIn(note).length;
      return found;
    }
  };
};
