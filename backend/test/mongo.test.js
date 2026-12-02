'use strict';
// MongoDB as the permanent record: load on start, save every change, survive a restart.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Accounts } = require('../server/accounts');
const { MongoStore } = require('../server/mongo');

/** Just enough of a MongoDB database for the store: collections of documents by _id. */
function fakeMongo() {
  const data = new Map();
  const col = (name) => data.get(name) || data.set(name, new Map()).get(name);
  const db = {
    data,
    fail: 0, // make the next N saves fail
    writes: 0,
    collection: (name) => ({
      find: () => ({ toArray: async () => [...col(name).values()].map((d) => ({ ...d })) }),
      bulkWrite: async (ops) => {
        if (db.fail > 0) {
          db.fail--;
          throw new Error('connection lost');
        }
        for (const op of ops) {
          db.writes++;
          if (op.replaceOne) col(name).set(op.replaceOne.filter._id, { _id: op.replaceOne.filter._id, ...op.replaceOne.replacement });
          else col(name).delete(op.deleteOne.filter._id);
        }
      },
    }),
  };
  return db;
}
const quiet = { error() {} };
const tok = (n) => `mongo-device-${n}-0123456789abcdef`;
async function start(db, opts = {}, loadOpts) {
  const acc = new Accounts({ otpMode: 'number', ...opts });
  const store = new MongoStore(db, { log: quiet });
  const info = await store.load(acc, loadOpts);
  return { acc, store, info };
}

test('accounts are saved to MongoDB and are all there again after a restart', async () => {
  const db = fakeMongo();
  let { acc, store, info } = await start(db);
  assert.deepEqual(info, { accounts: 0, imported: 0 });

  const a = acc.identify(tok(1), { name: 'Asha', avatar: 'p04.svg' });
  const b = acc.identify(tok(2), { name: 'Bala' });
  acc.phoneLogin({ userId: a.user.id, tokenHash: a.tokenHash, phone: '98765 12345' });
  acc.recordResult(a.user.id, { friends: true, won: true, captures: 2 });
  acc.friendRequest(a.user.id, b.user.id);
  await store.flush();

  const saved = db.data.get('users').get(a.user.id);
  assert.equal(saved.name, 'Asha');
  assert.equal(saved.phone, '+919876512345');
  assert.equal(saved.wins, 1);
  assert.equal(db.data.get('devices').size, 2);
  assert.equal(db.data.get('friends').size, 1);
  assert.equal(db.data.has('otps'), false, 'login codes are not kept');
  const coins = acc.user(a.user.id).coins;
  acc.close();

  // the server restarts: a fresh working copy, filled from MongoDB
  ({ acc, store, info } = await start(db));
  assert.equal(info.accounts, 2);
  const again = acc.identify(tok(1), {});
  assert.equal(again.user.id, a.user.id, 'the phone still belongs to the same account');
  assert.equal(again.user.name, 'Asha');
  assert.equal(again.user.avatar, 'p04.svg');
  assert.equal(again.user.coins, coins);
  assert.equal(again.user.wins, 1);
  assert.equal(acc.friendList(a.user.id).length, 1);
  // a new phone with the same number still finds the account
  const c = acc.identify(tok(3), { name: 'New phone' });
  assert.deepEqual(acc.phoneLogin({ userId: c.user.id, tokenHash: c.tokenHash, phone: '9876512345' }), { ok: true, switched: true });

  // only what changed is written, and removals are removed
  await store.flush();
  db.writes = 0;
  acc.setProfile(a.user.id, { name: 'Asha K' });
  acc.logout(again.tokenHash);
  await store.flush();
  assert.equal(db.writes, 2, 'one account updated, one device removed');
  assert.equal(db.data.get('users').get(a.user.id).name, 'Asha K');
  assert.equal(db.data.get('devices').has(again.tokenHash), false);
  await store.flush();
  assert.equal(db.writes, 2, 'nothing to save when nothing changed');
  acc.close();
});

test('changes are saved by themselves shortly after they happen, and again if MongoDB was unreachable', async () => {
  const db = fakeMongo();
  const { acc, store } = await start(db);
  const a = acc.identify(tok(1), { name: 'Auto' });
  assert.equal(db.data.get('users') ? db.data.get('users').size : 0, 0, 'not yet');
  await new Promise((r) => setTimeout(r, 450));
  assert.equal(db.data.get('users').get(a.user.id).name, 'Auto', 'saved without being asked');

  db.fail = 1;
  acc.setProfile(a.user.id, { name: 'Later' });
  await store.flush(); // fails, stays queued
  assert.equal(db.data.get('users').get(a.user.id).name, 'Auto');
  assert.ok(store.dirty.has('users'));
  await store.flush(); // MongoDB is back
  assert.equal(db.data.get('users').get(a.user.id).name, 'Later');
  acc.close();
});

test('moving to MongoDB: the accounts in the old database file are copied over, once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ludo-mongo-'));
  const file = path.join(dir, 'ludo.db');
  try {
    const old = new Accounts({ file, otpMode: 'number' });
    const a = old.identify(tok(1), { name: 'Old timer' });
    old.phoneLogin({ userId: a.user.id, tokenHash: a.tokenHash, phone: '9876511111' });
    old.run('UPDATE users SET coins = 4321 WHERE id = ?', a.user.id);
    old.close();

    const db = fakeMongo();
    let { acc, info } = await start(db, {}, { importFile: file });
    assert.deepEqual(info, { accounts: 1, imported: 1 });
    assert.equal(db.data.get('users').get(a.user.id).coins, 4321, 'now in MongoDB');
    assert.equal(acc.identify(tok(1), {}).user.id, a.user.id);
    acc.identify(tok(2), { name: 'Newcomer' });
    acc.close();

    // from now on MongoDB is the record: the file is not read again
    ({ acc, info } = await start(db, {}, { importFile: file }));
    assert.equal(info.imported, 0);
    acc.close();
    // a missing file is no problem either
    assert.deepEqual((await start(fakeMongo(), {}, { importFile: path.join(dir, 'nope.db') })).info, { accounts: 0, imported: 0 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
