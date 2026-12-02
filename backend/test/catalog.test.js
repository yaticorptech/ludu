'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../server/catalog');

const ANIMS = new Set(['bounce', 'spin', 'pulse', 'pop', 'shake', 'sway']); // the ones the stylesheet knows

test('stickers: unique ids, a caption, an emoji and a known animation', () => {
  const ids = new Set();
  for (const s of C.STICKERS) {
    assert.ok(!ids.has(s.id), `duplicate sticker id ${s.id}`);
    ids.add(s.id);
    assert.match(s.id, /^[a-z0-9-]+$/);
    assert.ok(s.emoji && s.text && s.text.length <= 20, `caption fits on a sticker: ${s.id}`);
    assert.ok(ANIMS.has(s.anim), `${s.id} uses an animation that exists`);
  }
});

test('the Tulu pack is there, with a meaning for every phrase', () => {
  const tulu = C.STICKERS.filter((s) => s.pack === 'tulu');
  assert.ok(tulu.length >= 40, `Tulu stickers: ${tulu.length}`);
  for (const s of tulu) {
    assert.ok(s.id.startsWith('tulu-'));
    assert.ok(s.en && s.en.length > 2, `${s.id} has a meaning`);
  }
  assert.ok(C.STICKERS.filter((s) => s.pack !== 'tulu').length >= 12, 'the original stickers are still there');
  assert.equal(C.publicCatalog.stickers, C.STICKERS, 'phones receive both packs');
});

test('shop items resolve by key', () => {
  assert.equal(C.item('board:teak').price, 600);
  assert.equal(C.item('dice:neon').type, 'dice');
  assert.equal(C.item('dice:nope'), null);
  assert.equal(C.item('hat:gold'), null);
});
