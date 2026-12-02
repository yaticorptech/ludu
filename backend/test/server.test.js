'use strict';
// The game server on its own address: which websites may use it, and what it serves.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { io: connect } = require('socket.io-client');
const { createServer } = require('../server/index');
const { originCheck } = require('../server/util');

const SITE = 'https://ludo.example';
const HANDSHAKE = '/socket.io/?EIO=4&transport=polling';

async function withServer(opts, fn) {
  const srv = createServer({ speed: 0, ...opts });
  await new Promise((r) => srv.server.listen(0, r));
  try {
    await fn(`http://localhost:${srv.server.address().port}`);
  } finally {
    await srv.close();
  }
}

const connected = (base, extraHeaders) =>
  new Promise((resolve) => {
    const sock = connect(base, { auth: { token: `origin-test-${Math.random().toString(36).slice(2)}-padding` }, transports: ['websocket'], extraHeaders, reconnection: false });
    const done = (ok) => {
      sock.close();
      resolve(ok);
    };
    sock.on('me', () => done(true));
    sock.on('connect_error', () => done(false));
  });

test('originCheck reads the FRONTEND_ORIGIN setting', () => {
  assert.equal(originCheck(undefined), null, 'nothing set: any website');
  assert.equal(originCheck(''), null);
  assert.equal(originCheck(' , '), null);
  assert.equal(originCheck('*'), null);

  const one = originCheck('https://ludo.example');
  assert.equal(one('https://ludo.example'), true);
  assert.equal(one('https://LUDO.example'), true, 'host names ignore case');
  assert.equal(one('https://ludo.example.evil.com'), false);
  assert.equal(one('https://evil-ludo.example'), false);
  assert.equal(one('http://ludo.example'), false, 'http is another origin');
  assert.equal(one('https://ludoXexample'), false, 'the dot is a dot');
  assert.equal(one(undefined), false);

  // the way people paste addresses
  for (const typed of ['https://ludo.example/', 'ludo.example', ' https://ludo.example/?room=ABCD ']) {
    assert.equal(originCheck(typed)('https://ludo.example'), true, typed);
  }

  const many = originCheck('https://ludo.example, https://ludo-*.vercel.app,http://localhost:3000');
  assert.equal(many('https://ludo.example'), true);
  assert.equal(many('https://ludo-git-main-me.vercel.app'), true, 'preview deployments');
  assert.equal(many('https://other.vercel.app'), false);
  assert.equal(many('http://localhost:3000'), true);
  assert.equal(many('http://localhost:3001'), false);
  assert.equal(originCheck(['https://a.example', 'https://b.example'])('https://b.example'), true, 'a list works too');
});

test('with no FRONTEND_ORIGIN any website may use the server', async () => {
  await withServer({}, async (base) => {
    const health = await fetch(`${base}/health`, { headers: { Origin: 'https://anything.example' } });
    assert.equal(health.headers.get('access-control-allow-origin'), '*');
    const hs = await fetch(base + HANDSHAKE, { headers: { Origin: 'https://anything.example' } });
    assert.equal(hs.status, 200);
    assert.equal(hs.headers.get('access-control-allow-origin'), '*');
    assert.equal(await connected(base, { Origin: 'https://anything.example' }), true);
  });
});

test('FRONTEND_ORIGIN lets in that website only', async () => {
  await withServer({ origins: `${SITE}/` }, async (base) => {
    const ok = await fetch(`${base}/health`, { headers: { Origin: SITE } });
    assert.equal(ok.headers.get('access-control-allow-origin'), SITE);
    assert.match(ok.headers.get('vary') || '', /origin/i);
    const other = await fetch(`${base}/health`, { headers: { Origin: 'https://evil.example' } });
    assert.equal(other.headers.get('access-control-allow-origin'), null);

    // voice clips are fetched by the website from this other address
    const clip = await fetch(`${base}/v/ABCD/nope`, { headers: { Origin: SITE } });
    assert.equal(clip.status, 404);
    assert.equal(clip.headers.get('access-control-allow-origin'), SITE);

    // the game connection: long-polling…
    const hs = await fetch(base + HANDSHAKE, { headers: { Origin: SITE } });
    assert.equal(hs.status, 200);
    assert.equal(hs.headers.get('access-control-allow-origin'), SITE);
    assert.equal((await fetch(base + HANDSHAKE, { headers: { Origin: 'https://evil.example' } })).status, 403);
    // …and WebSocket, which browsers do not guard themselves
    assert.equal(await connected(base, { Origin: SITE }), true);
    assert.equal(await connected(base, { Origin: 'https://evil.example' }), false);
    // not a web page (no Origin): monitoring, tests
    assert.equal(await connected(base), true);
    assert.equal((await fetch(`${base}/health`)).status, 200);
  });
});

test('the server alone answers at / and does not serve the website', async () => {
  await withServer({}, async (base) => {
    const res = await fetch(`${base}/`);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).ok, true);
    assert.equal((await fetch(`${base}/js/app.js`)).status, 404);
    assert.equal((await fetch(`${base}/socket.io/socket.io.js`)).status, 200, 'socket.io still answers on its path');
  });
});

test('it can serve the website too, for running everything on one computer', async () => {
  await withServer({ frontend: path.join(__dirname, '..', '..', 'frontend') }, async (base) => {
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /<title>Ludo Katte/);
    // every script the page asks for is there
    for (const [, src] of html.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)) {
      assert.equal((await fetch(base + src)).status, 200, src);
    }
    assert.match(await (await fetch(`${base}/config.js`)).text(), /LUDO_SERVER = ''/, 'same address by default');
  });
});

test('login by number alone, over the wire: a second phone gets the first phone\'s account', async () => {
  await withServer({ otpMode: 'number' }, async (base) => {
    const phone = (token) =>
      new Promise((resolve) => {
        const sock = connect(base, { auth: { token, name: 'Asha' }, transports: ['websocket'], reconnection: false });
        const ask = (ev, p) => new Promise((res) => sock.emit(ev, p, res));
        sock.on('me', (me) => resolve({ sock, me, ask }));
      });
    const first = await phone('first-phone-0123456789abcdef');
    assert.equal(first.me.auth.phone, 'number');
    assert.equal((await first.ask('acct:phone', { phone: 'abc' })).error, 'Enter a valid mobile number');
    assert.deepEqual(await first.ask('acct:phone', { phone: '98765 00011' }), { ok: true, switched: false });

    const second = await phone('second-phone-0123456789abcdef');
    assert.notEqual(second.me.account.id, first.me.account.id);
    // not while sitting in a room: the identity behind the seat would change
    await second.ask('room:create', { kind: 'friends', mode: 'classic' });
    assert.equal((await second.ask('acct:phone', { phone: '9876500011' })).error, 'Leave the room first');
    await second.ask('room:leave', {});
    assert.deepEqual(await second.ask('acct:phone', { phone: '9876500011' }), { ok: true, switched: true });
    second.sock.close();

    const again = await phone('second-phone-0123456789abcdef'); // the page reloads after logging in
    assert.equal(again.me.account.id, first.me.account.id);
    assert.equal(again.me.account.linked.phone, '+91 ••••• 0011');

    // a few tries per connection, then it stops answering with accounts
    let last;
    for (let i = 0; i < 8; i++) last = await again.ask('acct:phone', { phone: `90000000${10 + i}` });
    assert.match(last.error, /Too many tries/);
    first.sock.close();
    again.sock.close();
  });
});

test('with a login required, nobody sits down at a game before logging in', async () => {
  const phone = (base, token) =>
    new Promise((resolve) => {
      const sock = connect(base, { auth: { token, name: 'Ravi' }, transports: ['websocket'], reconnection: false });
      const ask = (ev, p) => new Promise((res) => sock.emit(ev, p, res));
      sock.on('me', (me) => resolve({ sock, me, ask }));
    });
  await withServer({ otpMode: 'number', requireLogin: true }, async (base) => {
    const host = await phone(base, 'host-phone-0123456789abcdef');
    assert.equal(host.me.auth.required, true);
    for (const kind of ['friends', 'bots', 'local']) {
      assert.deepEqual(await host.ask('room:create', { kind, players: 2 }), { error: 'Log in to play', login: true });
    }
    assert.ok((await host.ask('acct:phone', { phone: '9876500021' })).ok);
    const made = await host.ask('room:create', { kind: 'friends', mode: 'classic' });
    assert.ok(made.ok && made.code);

    const guest = await phone(base, 'guest-phone-0123456789abcdef');
    assert.deepEqual(await guest.ask('room:join', { code: made.code }), { error: 'Log in to play', login: true });
    assert.ok((await guest.ask('acct:phone', { phone: '9876500022' })).ok);
    assert.equal((await guest.ask('room:join', { code: made.code })).ok, true);
    host.sock.close();
    guest.sock.close();
  });
  // asking for a login that does not exist would lock everyone out: the setting is ignored
  await withServer({ otpMode: 'off', requireLogin: true }, async (base) => {
    const p = await phone(base, 'open-phone-0123456789abcdef');
    assert.equal(p.me.auth.required, false);
    assert.ok((await p.ask('room:create', { kind: 'bots', players: 2 })).ok);
    p.sock.close();
  });
});
