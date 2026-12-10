import test from 'node:test';
import assert from 'node:assert/strict';
import { endingDefect } from '../scripts/eval/ending-defects.mjs';

test('surface classifier distinguishes detached, repeated, announced, and integrated endings', () => {
  assert.equal(endingDefect('ました。', 'ました。'), 'cue_only');
  assert.equal(endingDefect('駅に着いた。\nました。', 'ました。'), 'detached');
  assert.equal(endingDefect('駅に着きました。ました。', 'ました。'), 'duplicate');
  assert.equal(endingDefect('答えの文末は「ました。', 'ました。'), 'announced');
  assert.equal(endingDefect('駅に着きました。', 'ました。'), null);
  assert.equal(endingDefect('いい天気です。', '。'), null);
  assert.equal(endingDefect('駅に着いた。', 'ました。'), null);
});
