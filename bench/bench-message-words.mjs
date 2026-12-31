import {wordsOf} from '../plugins/program-clerk/scripts/lib/sessions/claude-code.mjs';

// A paste of a log: once in about 2 KB of plain lines, a tag and a paste's mark that nothing closes. It ends
// with a run of blank lines, a sixteenth of the whole.
const LINE = 'The session read the log and wrote the note, then it ran every check again.\n';
const PART = `${LINE.repeat(26)}grep: <system-reminder> and <pasted_content id="a1">\n`;

export const params = [64, 128, 256, 512, 1024];

export default kilobytes => {
  const size = kilobytes * 1024;
  const message = `${PART.repeat(Math.ceil(size / PART.length))}${'\n'.repeat(size / 16)}go on`;
  return {
    "a message's words": n => {
      let length = 0;
      for (let i = 0; i < n; ++i) length += wordsOf(message).length;
      return length;
    }
  };
};
