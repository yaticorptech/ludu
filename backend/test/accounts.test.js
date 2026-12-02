'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Accounts, normalizePhone } = require('../server/accounts');
const C = require('../server/catalog');

const DAY = 86400000;
function fresh(opts = {}) {
  const clock = { t: Date.UTC(2026, 11, 2, 6, 0, 0) }; // 2 Dec 2026, 11:30 in India
  const acc = new Accounts({ now: () => clock.t, ...opts });
  return { acc, clock };
}
const tok = (n) => `device-token-${n}-0123456789abcdef`;

test('a device gets a guest account once, and keeps it', () => {
  const { acc } = fresh();
  const a = acc.identify(tok(1), { name: '  Asha <b> ', avatar: 'p09.svg' });
  assert.equal(a.user.name, 'Asha b');
  assert.equal(a.user.avatar, 'p09.svg');
  assert.equal(a.user.coins, C.START_COINS);
  assert.match(a.user.code, /^[A-Z2-9]{6}$/);
  const again = acc.identify(tok(1), { name: 'Someone else' });
  assert.equal(again.user.id, a.user.id);
  assert.equal(again.user.name, 'Asha b', 'the saved name wins over what the device sends');
  assert.notEqual(acc.identify(tok(2), {}).user.id, a.user.id);
  const me = acc.me(a.user);
  assert.ok(!JSON.stringify(me).includes(tok(1)));
  assert.deepEqual(me.linked, { phone: null, google: null });
});

test('daily bonus: once a day, grows with a streak, resets after a missed day', () => {
  const { acc, clock } = fresh();
  const { user } = acc.identify(tok(1), {});
  assert.deepEqual(
    { available: acc.dailyStatus(user).available, amount: acc.dailyStatus(user).amount, day: acc.dailyStatus(user).day },
    { available: true, amount: 100, day: 1 }
  );
  assert.equal(acc.claimDaily(user.id).amount, 100);
  assert.ok(acc.claimDaily(user.id).error, 'second claim the same day is refused');
  assert.equal(acc.user(user.id).coins, C.START_COINS + 100);

  clock.t += DAY;
  assert.equal(acc.claimDaily(user.id).amount, 150);
  clock.t += DAY;
  assert.equal(acc.claimDaily(user.id).amount, 200);

  clock.t += 2 * DAY; // skipped a day
  const r = acc.claimDaily(user.id);
  assert.equal(r.amount, 100);
  assert.equal(r.day, 1);

  for (let i = 2; i <= 7; i++) {
    clock.t += DAY;
    assert.equal(acc.claimDaily(user.id).amount, C.REWARDS.daily[i - 1]);
  }
  clock.t += DAY;
  assert.equal(acc.claimDaily(user.id).day, 1, 'after day 7 the week starts again');
});

test('daily bonus follows the Indian calendar day, not UTC', () => {
  const { acc, clock } = fresh();
  const { user } = acc.identify(tok(1), {});
  clock.t = Date.UTC(2026, 11, 2, 18, 0, 0); // 23:30 IST on 2 Dec
  assert.ok(acc.claimDaily(user.id).ok);
  clock.t = Date.UTC(2026, 11, 2, 19, 0, 0); // 00:30 IST on 3 Dec — a new day in India, same day in UTC
  assert.equal(acc.claimDaily(user.id).amount, 150);
});

test('shop: buying needs enough coins, owned themes can be switched freely', () => {
  const { acc } = fresh();
  const { user } = acc.identify(tok(1), {});
  assert.ok(acc.buy(user.id, 'board:royal').error.includes('more coins'));
  assert.ok(acc.buy(user.id, 'board:nope').error);
  assert.ok(acc.buy(user.id, 'board:classic').error, 'free items are already owned');
  assert.ok(acc.equip(user.id, 'dice:gold').error, 'cannot use what you do not own');

  assert.ok(acc.buy(user.id, 'dice:gold').ok);
  let me = acc.me(acc.user(user.id));
  assert.equal(me.coins, C.START_COINS - 300);
  assert.equal(me.dice, 'gold', 'a new purchase is put to use straight away');
  assert.deepEqual(me.owned, ['dice:gold']);
  assert.ok(acc.buy(user.id, 'dice:gold').error, 'cannot pay twice');

  assert.ok(acc.equip(user.id, 'dice:classic').ok);
  assert.equal(acc.user(user.id).dice, 'classic');
  assert.ok(acc.equip(user.id, 'dice:gold').ok);
  assert.equal(acc.user(user.id).coins, C.START_COINS - 300, 'switching is free');
});

test('results: coins and stats for friends games and computer games are kept apart', () => {
  const { acc } = fresh();
  const { user } = acc.identify(tok(1), {});
  let r = acc.recordResult(user.id, { friends: true, won: true, captures: 3 });
  assert.equal(r.earned, 100 + 15);
  assert.deepEqual(r.lines.map((l) => l.label), ['Win', '3 captures']);
  r = acc.recordResult(user.id, { friends: true, won: false, second: true, captures: 0 });
  assert.equal(r.earned, 40);
  r = acc.recordResult(user.id, { friends: true, won: false, captures: 1 });
  assert.equal(r.earned, 15 + 5);
  r = acc.recordResult(user.id, { friends: false, won: true, captures: 50 });
  assert.equal(r.earned, 30 + 100, 'capture bonus is capped');
  const me = acc.me(acc.user(user.id));
  assert.deepEqual(me.stats, { games: 3, wins: 1, captures: 4, botGames: 1, botWins: 1 });
  assert.equal(me.coins, C.START_COINS + 115 + 40 + 20 + 130);
});

test('friends: request, accept, mutual request, remove', () => {
  const { acc } = fresh();
  const a = acc.identify(tok(1), { name: 'A' }).user;
  const b = acc.identify(tok(2), { name: 'B' }).user;
  const c = acc.identify(tok(3), { name: 'C' }).user;

  assert.ok(acc.friendRequest(a.id, a.id).error);
  assert.ok(acc.friendRequest(a.id, 'nobody').error);
  assert.equal(acc.friendRequest(a.id, b.id).relation, 'outgoing');
  assert.equal(acc.relation(b.id, a.id), 'incoming');
  assert.deepEqual(acc.friendIds(a.id), [], 'a request alone shows nothing about the other player');
  assert.ok(acc.friendAccept(a.id, b.id).error, 'only the person asked can accept');
  assert.ok(acc.friendAccept(b.id, a.id).ok);
  assert.equal(acc.relation(a.id, b.id), 'friend');
  assert.equal(acc.relation(b.id, a.id), 'friend');

  // both ask each other -> friends straight away
  acc.friendRequest(a.id, c.id);
  const r = acc.friendRequest(c.id, a.id);
  assert.equal(r.relation, 'friend');
  assert.equal(r.accepted, true);
  assert.deepEqual(acc.friendIds(a.id).sort(), [b.id, c.id].sort());
  assert.deepEqual(acc.friendList(a.id).map((f) => `${f.name}:${f.relation}`), ['B:friend', 'C:friend']);

  assert.equal(acc.byCode(b.code.toLowerCase()).id, b.id, 'friend codes are not case sensitive');
  acc.friendRemove(a.id, b.id);
  assert.equal(acc.relation(b.id, a.id), 'none');
});

test('leaderboard: friends ranking and the top list', () => {
  const { acc } = fresh();
  const [a, b, c, d] = [1, 2, 3, 4].map((n) => acc.identify(tok(n), { name: 'P' + n }).user);
  const win = (u, n) => { for (let i = 0; i < n; i++) acc.recordResult(u.id, { friends: true, won: true }); };
  const lose = (u, n) => { for (let i = 0; i < n; i++) acc.recordResult(u.id, { friends: true, won: false }); };
  win(a, 2); lose(a, 2);
  win(b, 5);
  win(c, 2); // same wins as A but a better win rate
  acc.friendRequest(a.id, b.id); acc.friendAccept(b.id, a.id);

  const friends = acc.leaderboard(a.id, 'friends');
  assert.deepEqual(friends.map((r) => r.name), ['P2', 'P1']);
  assert.equal(friends[1].me, true);

  const all = acc.leaderboard(d.id, 'all');
  assert.deepEqual(all.map((r) => r.name), ['P2', 'P3', 'P1', 'P4']);
  assert.equal(all[3].me, true);
  assert.equal(all[3].rank, null, 'no rank until you have played a game');
});

test('phone login: demo code, wrong tries, expiry, and getting an account back on a new phone', async () => {
  const { acc, clock } = fresh({ otpMode: 'demo' });
  const a = acc.identify(tok(1), { name: 'Saver' });
  assert.equal(normalizePhone('98765 43210'), '+919876543210');
  assert.equal(normalizePhone('+91-98765-43210'), '+919876543210');
  assert.equal(normalizePhone('12345'), null);
  assert.ok((await acc.requestOtp('123')).error);

  const sent = await acc.requestOtp('9876543210');
  assert.match(sent.demoCode, /^\d{6}$/);
  assert.ok((await acc.requestOtp('9876543210')).error, 'no spamming codes');
  const bad = sent.demoCode === '111111' ? '222222' : '111111';
  assert.equal(acc.verifyOtp({ userId: a.user.id, tokenHash: a.tokenHash, phone: '9876543210', code: bad }).error, 'Wrong code');
  const ok = acc.verifyOtp({ userId: a.user.id, tokenHash: a.tokenHash, phone: '9876543210', code: sent.demoCode });
  assert.deepEqual(ok, { ok: true, switched: false });
  assert.equal(acc.me(acc.user(a.user.id)).linked.phone, '+91 ••••• 3210');
  assert.ok(acc.verifyOtp({ userId: a.user.id, tokenHash: a.tokenHash, phone: '9876543210', code: sent.demoCode }).error, 'a code works once');
  acc.recordResult(a.user.id, { friends: true, won: true });

  // a brand-new phone logs in with the same number and lands in the saved account
  clock.t += 60000;
  const b = acc.identify(tok(2), { name: 'New phone' });
  assert.notEqual(b.user.id, a.user.id);
  const sent2 = await acc.requestOtp('+919876543210');
  assert.deepEqual(acc.verifyOtp({ userId: b.user.id, tokenHash: b.tokenHash, phone: '+919876543210', code: sent2.demoCode }), { ok: true, switched: true });
  const back = acc.identify(tok(2), {});
  assert.equal(back.user.id, a.user.id);
  assert.equal(back.user.wins, 1);

  // codes expire, and five wrong tries lock a code
  clock.t += 60000;
  const sent3 = await acc.requestOtp('9000000001');
  clock.t += 6 * 60000;
  assert.ok(acc.verifyOtp({ userId: a.user.id, tokenHash: a.tokenHash, phone: '9000000001', code: sent3.demoCode }).error.includes('expired'));
  const sent4 = await acc.requestOtp('9000000002');
  for (let i = 0; i < 5; i++) acc.verifyOtp({ userId: a.user.id, tokenHash: a.tokenHash, phone: '9000000002', code: 'nope' });
  assert.ok(acc.verifyOtp({ userId: a.user.id, tokenHash: a.tokenHash, phone: '9000000002', code: sent4.demoCode }).error.includes('Too many'));

  // logging out turns the device back into a fresh guest
  acc.logout(b.tokenHash);
  assert.notEqual(acc.identify(tok(2), {}).user.id, a.user.id);
});

test('phone login is refused when it is switched off; real SMS mode never reveals the code', async () => {
  const off = fresh({ otpMode: 'off' }).acc;
  assert.ok((await off.requestOtp('9876543210')).error);
  assert.equal(fresh().acc.otpMode, 'off', 'off unless asked for — demo mode is never a default');
  assert.ok((await fresh().acc.requestOtp('9876543210')).error);

  const capped = fresh({ otpMode: 'demo', otpHourlyCap: 3 });
  for (let i = 0; i < 3; i++) assert.ok((await capped.acc.requestOtp(`900000000${i}`)).ok);
  assert.ok((await capped.acc.requestOtp('9000000009')).error.includes('Too many'), 'bulk code requests are stopped');
  capped.clock.t += 3600001;
  assert.ok((await capped.acc.requestOtp('9000000009')).ok, 'and allowed again an hour later');

  const texts = [];
  const sms = fresh({ otpMode: 'sms', sms: async (to, body) => texts.push({ to, body }) }).acc;
  const res = await sms.requestOtp('9876543210');
  assert.equal(res.demoCode, undefined);
  assert.equal(texts.length, 1);
  assert.equal(texts[0].to, '+919876543210');
  assert.match(texts[0].body, /^\d{6} is your/);

  assert.equal(fresh({ otpMode: 'sms' }).acc.otpMode, 'off', 'SMS mode without a provider falls back to off, never to demo');
});

test('google login: only a token Google confirms for this app is accepted', async () => {
  const verifyGoogle = async (credential, clientId) => (credential === 'good' && clientId === 'my-client' ? { sub: 'g-123', email: 'p@example.com' } : null);
  const { acc } = fresh({ googleClientId: 'my-client', verifyGoogle });
  const a = acc.identify(tok(1), {});
  assert.ok((await acc.google({ userId: a.user.id, tokenHash: a.tokenHash, credential: 'forged' })).error);
  assert.deepEqual(await acc.google({ userId: a.user.id, tokenHash: a.tokenHash, credential: 'good' }), { ok: true, switched: false });
  assert.equal(acc.me(acc.user(a.user.id)).linked.google, 'p@example.com');
  const b = acc.identify(tok(2), {});
  assert.deepEqual(await acc.google({ userId: b.user.id, tokenHash: b.tokenHash, credential: 'good' }), { ok: true, switched: true });
  assert.equal(acc.identify(tok(2), {}).user.id, a.user.id);

  const none = fresh().acc;
  const c = none.identify(tok(3), {});
  assert.ok((await none.google({ userId: c.user.id, tokenHash: c.tokenHash, credential: 'good' })).error, 'off unless a client id is configured');
});

test('avatars: only pictures from the catalog are saved', () => {
  const { acc } = fresh();
  // a new account without a valid picture is given one
  for (const sent of [undefined, '', '😀', 'bot1.svg', '../config.js']) {
    const u = acc.identify(tok(`pic-${sent}`), { name: 'New', avatar: sent }).user;
    assert.ok(C.isAvatar(u.avatar), `${sent} -> ${u.avatar}`);
  }
  // changing it: a catalog picture is saved, anything else leaves the picture alone (the name still changes)
  const u = acc.identify(tok('pic-keep'), { name: 'Keep', avatar: 'p03.svg' }).user;
  assert.equal(acc.setProfile(u.id, { name: 'Keep', avatar: 'p11.svg' }).avatar, 'p11.svg');
  const after = acc.setProfile(u.id, { name: 'Renamed', avatar: '🦊' });
  assert.equal(after.avatar, 'p11.svg');
  assert.equal(after.name, 'Renamed');
  assert.equal(acc.setProfile(u.id, { name: 'Renamed' }).avatar, 'p11.svg');
});

test('avatars: accounts saved with an emoji get a picture when the server starts', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ludo-avatars-'));
  const file = path.join(dir, 'ludo.db');
  try {
    let acc = new Accounts({ file });
    const old = acc.identify(tok('old'), { name: 'Old', avatar: 'p01.svg' }).user;
    const kept = acc.identify(tok('kept'), { name: 'Kept', avatar: 'p20.svg' }).user;
    acc.run('UPDATE users SET avatar = ?, coins = 777 WHERE id = ?', '🐵', old.id); // as saved by the emoji version
    acc.close();

    acc = new Accounts({ file });
    const now = acc.user(old.id);
    assert.ok(C.isAvatar(now.avatar), `emoji replaced by ${now.avatar}`);
    assert.equal(now.coins, 777, 'nothing else about the account changes');
    assert.equal(now.name, 'Old');
    assert.equal(acc.user(kept.id).avatar, 'p20.svg', 'a picture that was already chosen stays');
    acc.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('phone login by number alone: no code, and the same number brings the account back on a new phone', async () => {
  const { acc } = fresh({ otpMode: 'number' });
  assert.equal(acc.authInfo().phone, 'number');
  const a = acc.identify(tok(1), { name: 'Saver' });
  assert.equal(acc.phoneLogin({ userId: a.user.id, tokenHash: a.tokenHash, phone: '12345' }).error, 'Enter a valid mobile number');
  assert.deepEqual(acc.phoneLogin({ userId: a.user.id, tokenHash: a.tokenHash, phone: '98765 43210' }), { ok: true, switched: false });
  assert.equal(acc.me(acc.user(a.user.id)).linked.phone, '+91 ••••• 3210');
  acc.recordResult(a.user.id, { friends: true, won: true });
  // the same phone logging in again changes nothing
  assert.deepEqual(acc.phoneLogin({ userId: a.user.id, tokenHash: a.tokenHash, phone: '9876543210' }), { ok: true, switched: false });

  // a brand-new phone types the number (written another way) and lands in the saved account
  const b = acc.identify(tok(2), { name: 'New phone' });
  assert.notEqual(b.user.id, a.user.id);
  assert.deepEqual(acc.phoneLogin({ userId: b.user.id, tokenHash: b.tokenHash, phone: '+91-98765-43210' }), { ok: true, switched: true });
  const back = acc.identify(tok(2), {});
  assert.equal(back.user.id, a.user.id);
  assert.equal(back.user.wins, 1);

  // codes play no part in this mode
  assert.ok((await acc.requestOtp('9876543210')).error);
  assert.ok(acc.verifyOtp({ userId: a.user.id, tokenHash: a.tokenHash, phone: '9876543210', code: '000000' }).error);
});

test('login by number alone only works when the server is set to it, and is capped per hour', () => {
  for (const otpMode of ['off', 'demo', undefined]) {
    const { acc } = fresh({ otpMode });
    const u = acc.identify(tok(1), {});
    assert.ok(acc.phoneLogin({ userId: u.user.id, tokenHash: u.tokenHash, phone: '9876543210' }).error, `mode ${otpMode}`);
    assert.equal(acc.me(acc.user(u.user.id)).linked.phone, null, 'nothing was saved');
  }
  const sms = fresh({ otpMode: 'sms', sms: async () => {} }).acc;
  const s = sms.identify(tok(1), {});
  assert.ok(sms.phoneLogin({ userId: s.user.id, tokenHash: s.tokenHash, phone: '9876543210' }).error, 'a server that sends codes insists on the code');

  const { acc, clock } = fresh({ otpMode: 'number', otpHourlyCap: 3 });
  const u = acc.identify(tok(1), {});
  for (let i = 0; i < 3; i++) assert.ok(acc.phoneLogin({ userId: u.user.id, tokenHash: u.tokenHash, phone: `900000000${i}` }).ok);
  assert.ok(acc.phoneLogin({ userId: u.user.id, tokenHash: u.tokenHash, phone: '9000000009' }).error.includes('Too many'));
  clock.t += 61 * 60000;
  assert.ok(acc.phoneLogin({ userId: u.user.id, tokenHash: u.tokenHash, phone: '9000000009' }).ok, 'the cap is per hour');
});
