import test from 'tape-six';
import {sayUpkeep} from '../plugins/program-clerk/scripts/lib/upkeep.mjs';
import {removeAll, scratch} from './helpers.mjs';

const ACTION = {text: 'run it'};
const MARKS = {text: 'few marks', once: 'marks'};
const REVIEW = {text: 'a review', once: 'review'};

test('an Upkeep line with nothing for the person to do is said once on a machine, until it comes back', t => {
  const home = scratch();
  const env = {XDG_STATE_HOME: home};
  const conn = {base: 'https://api.example.test', key: 'k'};
  // What one /pickup shows.
  const pickup = (symptoms, {project = 'shop', shows = true} = {}) => {
    const {lines, keep} = sayUpkeep(conn, project, symptoms, env);
    if (shows) keep();
    return lines;
  };
  try {
    t.deepEqual(pickup([ACTION, MARKS], {shows: false}), ['run it', 'few marks']);
    t.deepEqual(
      pickup([ACTION, MARKS]),
      ['run it', 'few marks'],
      'a digest no one saw counts for none'
    );
    t.deepEqual(
      pickup([ACTION, MARKS]),
      ['run it'],
      'what the person can act on is said each time'
    );
    t.deepEqual(pickup([{...MARKS, text: 'fewer'}, REVIEW]), ['a review'], 'by its kind');
    t.deepEqual(pickup([MARKS], {project: 'blog'}), ['few marks'], 'in each project');
    t.deepEqual(pickup(null), [], 'with no plan read, nothing is said');
    t.deepEqual(pickup([MARKS]), [], 'and nothing forgotten');
    t.deepEqual(pickup([]), [], 'once it is gone');
    t.deepEqual(pickup([MARKS]), ['few marks'], 'it is said again when it comes back');
  } finally {
    removeAll(home);
  }
});
