import {rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'tape-six';
import {lastRowsOf, rowsOf} from '../plugins/program-clerk/scripts/lib/sessions/rows.mjs';
import {removeAll, scratch} from './helpers.mjs';

const WANTED = /"type":"turn_(?:start|end)"/;

test("a log's last rows are the end of all its rows, wherever a block cuts it", t => {
  const dir = scratch();
  const file = join(dir, 'log.jsonl');
  const row = (type, more = '') => JSON.stringify({type, more});
  const logs = {
    'one block': [row('turn_start'), row('text', 'ab'), row('turn_end')].join('\n') + '\n',
    'no line end at its end': [row('turn_start'), row('turn_end')].join('\n'),
    'lines past a block, in two-byte and four-byte letters': [
      row('turn_start', 'я'.repeat(40)),
      row('text', '😀'.repeat(60)),
      row('turn_end', 'é😀'.repeat(30)),
      row('text', 'x'.repeat(200))
    ].join('\r\n'),
    'a cut row among them': [row('turn_start'), '{"type":"turn_end"', row('turn_end')].join('\n'),
    'none wanted': [row('text'), row('text')].join('\n'),
    empty: ''
  };
  try {
    for (const [name, text] of Object.entries(logs)) {
      writeFileSync(file, text);
      const all = rowsOf(file, WANTED);
      for (const block of [1, 2, 3, 7, 64, 100, 65_536])
        for (const count of [1, 2, 9])
          t.deepEqual(
            lastRowsOf(file, WANTED, count, {block}),
            all.slice(-count),
            `${name}: ${count} by ${block}`
          );
    }
    writeFileSync(file, logs['one block']);
    const isStart = ({type}) => type === 'turn_start';
    t.deepEqual(
      lastRowsOf(file, WANTED, 1, {isRow: isStart}),
      rowsOf(file, WANTED).filter(isStart)
    );
    rmSync(file);
    t.deepEqual(lastRowsOf(file, WANTED, 1), [], 'a log that is gone');
  } finally {
    removeAll(dir);
  }
});
