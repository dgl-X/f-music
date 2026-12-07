import assert from 'node:assert/strict';
import test from 'node:test';
import {splitTrackTitle,formatTrackTitle} from '../public/track-title.js';
test('explicit remix and soundtrack suffixes are separated without guessing ordinary brackets',()=>{
  assert.deepEqual(splitTrackTitle('Trava u Doma (Geoffrey Day Remix)'),{title:'Trava u Doma',version:'Geoffrey Day Remix'});
  assert.deepEqual(splitTrackTitle('Песня [из фильма «Кино»]'),{title:'Песня',version:'из фильма «Кино»'});
  assert.deepEqual(splitTrackTitle('Song — Live'),{title:'Song',version:'Live'});
  assert.deepEqual(splitTrackTitle('Song (Part 2)'),{title:'Song (Part 2)',version:''});
});
test('version labels escape HTML instead of inserting source markup',()=>{
  const escape=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  const html=formatTrackTitle('Song (<img> Remix)',escape);
  assert.match(html,/&lt;img&gt; Remix/);assert.doesNotMatch(html,/<img>/);
});
