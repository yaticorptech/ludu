'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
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

test('avatars: every picture in the catalog is a file of the website, and none is left over', () => {
  const dir = path.join(__dirname, '..', '..', 'frontend', 'avatars');
  const listed = [...C.AVATARS, ...C.BOT_AVATARS, ...C.SEAT_AVATARS];
  assert.equal(new Set(listed).size, listed.length, 'no picture is listed twice');
  for (const file of listed) {
    assert.match(file, /^[\w-]+\.(svg|png|jpe?g|webp)$/i, `${file}: a plain file name the website will accept`);
    assert.ok(fs.existsSync(path.join(dir, file)), `${file} is missing from frontend/avatars`);
  }
  assert.deepEqual(fs.readdirSync(dir).filter((f) => !f.startsWith('.')).sort(), [...listed].sort(), 'no picture without a catalog entry');
  assert.ok(C.AVATARS.length >= 20, 'plenty to choose from');
  assert.equal(C.BOT_AVATARS.length, 8, 'a table of eight can be one person and seven computers');
  assert.equal(C.SEAT_AVATARS.length, 4);
  assert.equal(C.publicCatalog.avatars, C.AVATARS, 'phones are told which pictures they can choose');
  assert.ok(C.isAvatar('p01.svg'));
  for (const bad of ['bot1.svg', 'pawn0.svg', '😀', '', null, undefined, '../config.js', 'p01.svg ']) assert.equal(C.isAvatar(bad), false, String(bad));
});
