'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const os = require('os');
const express = require('express');
const { Server } = require('socket.io');
const { RoomManager } = require('./rooms');
const { Accounts, twilioSender } = require('./accounts');
const { Social } = require('./social');
const { originCheck } = require('./util');

/**
 * @param {object} [opts]
 * @param {string|string[]} [opts.origins]  websites allowed to use this server from a browser
 *   (see originCheck). Nothing given = any website.
 * @param {string} [opts.frontend]  folder with the website, to serve it from here as well.
 *   Left out in production, where the website is hosted separately.
 */
function createServer(opts = {}) {
  const allowed = originCheck(opts.origins); // null = any website
  const app = express();
  const server = http.createServer(app);
  const io = new Server(server, {
    maxHttpBufferSize: 1.2e6, // room for a 30 s voice message
    pingInterval: 20000,
    pingTimeout: 25000,
    // The website is on another address than this server, so browsers ask for permission (CORS).
    // Requests without an Origin are not from a web page (tests, health checks) and are let in.
    cors: { origin: allowed ? (origin, cb) => cb(null, !origin || allowed(origin)) : '*' },
    allowRequest: allowed ? (req, cb) => cb(null, !req.headers.origin || allowed(req.headers.origin)) : undefined,
  });
  const accounts =
    opts.accounts ||
    new Accounts({
      file: opts.db, // ':memory:' unless a file is given
      otpMode: opts.otpMode,
      sms: opts.sms,
      googleClientId: opts.googleClientId,
      requireLogin: opts.requireLogin,
    });
  const rooms = new RoomManager(io, { ...opts, accounts });
  const social = new Social(rooms, accounts);

  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'same-origin');
    if (!allowed) res.set('Access-Control-Allow-Origin', '*');
    else {
      res.vary('Origin');
      if (req.headers.origin && allowed(req.headers.origin)) res.set('Access-Control-Allow-Origin', req.headers.origin);
    }
    next();
  });

  app.get('/health', (req, res) => res.json({ ok: true, rooms: rooms.rooms.size }));

  // voice messages are kept in memory for the life of the room
  app.get('/v/:code/:id', (req, res) => {
    const clip = rooms.getVoice(String(req.params.code).toUpperCase(), String(req.params.id));
    if (!clip) return res.status(404).json({ error: 'expired' });
    res.set({ 'Content-Type': clip.mime, 'Content-Length': clip.buf.length, 'Cache-Control': 'private, max-age=86400' });
    res.end(clip.buf);
  });

  if (opts.frontend) app.use(express.static(opts.frontend, { extensions: ['html'] }));
  else app.get('/', (req, res) => res.json({ ok: true, name: 'Ludo Katte game server' }));

  io.on('connection', (socket) => {
    rooms.attach(socket);
    if (socket.data.id) social.attach(socket);
  });

  return {
    app,
    server,
    io,
    rooms,
    accounts,
    social,
    close: () =>
      new Promise((resolve) => {
        rooms.close();
        io.close(() => {
          accounts.close();
          resolve();
        });
      }),
  };
}

if (require.main === module) {
  const PORT = Number(process.env.PORT) || 8190;
  const env = process.env;
  const onRailway = !!(env.RAILWAY_PROJECT_ID || env.RAILWAY_SERVICE_ID || env.RAILWAY_ENVIRONMENT);

  // Phone login: real SMS when Twilio is configured, otherwise off.
  // OTP_MODE=number asks for no code at all: typing a mobile number logs in. Simple, but anyone
  // who knows a player's number can open that player's account.
  // OTP_MODE=demo (what `npm run demo` sets) shows the code on screen instead — for trying it
  // on your own computer only.
  const twilio = env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_FROM;
  const otpMode = env.OTP_MODE || (twilio ? 'sms' : 'off');

  // Live talk: STUN is free and enough on most networks; a TURN relay (optional) covers the rest.
  const ice = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
  if (env.TURN_URL) ice.push({ urls: env.TURN_URL.split(','), username: env.TURN_USERNAME || '', credential: env.TURN_PASSWORD || '' });

  // The database has to sit on a disk that survives restarts. On Railway that is a volume:
  // attach one to the service and its folder is used automatically.
  const db = env.LUDO_DB || path.join(env.RAILWAY_VOLUME_MOUNT_PATH || path.join(__dirname, '..', 'data'), 'ludo.db');

  // `npm run dev` and `npm run demo` also serve the website (../frontend), so one command runs the
  // whole game on your own computer. In production the website is on Vercel and this stays unset.
  let frontend = env.SERVE_FRONTEND ? path.resolve(env.SERVE_FRONTEND) : null;
  if (frontend && !fs.existsSync(path.join(frontend, 'index.html'))) {
    console.warn(`  SERVE_FRONTEND: no index.html in ${frontend} — not serving the website`);
    frontend = null;
  }

  const accountOpts = {
    otpMode,
    sms: twilio ? twilioSender({ sid: env.TWILIO_ACCOUNT_SID, token: env.TWILIO_AUTH_TOKEN, from: env.TWILIO_FROM }) : null,
    googleClientId: env.GOOGLE_CLIENT_ID || null,
    requireLogin: /^(1|true|yes|on)$/i.test(env.REQUIRE_LOGIN || ''), // nobody plays before logging in
  };

  (async () => {
    // With MONGO_URI the accounts live in MongoDB (see mongo.js); otherwise in the database file.
    let mongo = null;
    let dbLine = db;
    if (env.MONGO_URI) {
      const { connectMongo, MongoStore } = require('./mongo');
      const { client, db: mdb } = await connectMongo(env.MONGO_URI);
      const working = new Accounts(accountOpts); // the copy the game works on, in memory
      const store = new MongoStore(mdb);
      const info = await store.load(working, { importFile: db });
      mongo = { client, store, accounts: working };
      dbLine = `MongoDB "${mdb.databaseName}" — ${info.accounts} account${info.accounts === 1 ? '' : 's'}${info.imported ? ` (${info.imported} copied over from ${db})` : ''}`;
    }

    const { server, accounts, close } = createServer({
      turnMs: env.TURN_SECONDS ? Number(env.TURN_SECONDS) * 1000 : undefined,
      db,
      ...accountOpts,
      accounts: mongo ? mongo.accounts : undefined,
      ice,
      origins: env.FRONTEND_ORIGIN,
      frontend,
    });
    server.listen(PORT, () => {
      console.log(`\n  Ludo Katte ${frontend ? 'is' : 'game server is'} running on port ${PORT}`);
      const phoneNote = {
        demo: '  ⚠ DEMO: codes are shown on screen — never run this mode on a public site',
        number: '  (no code: the number alone logs in — anyone who knows a number can open its account)',
        off: ' (set OTP_MODE=number for login by number alone, or TWILIO_* for SMS codes)',
      };
      console.log(`  Phone login   : ${accounts.otpMode}${phoneNote[accounts.otpMode] || ''}`);
      console.log(`  Google login  : ${accounts.googleClientId ? 'on' : 'off (set GOOGLE_CLIENT_ID)'}`);
      console.log(`  Play          : ${accounts.requireLogin ? 'only after logging in (REQUIRE_LOGIN)' : env.REQUIRE_LOGIN ? 'open to everyone — REQUIRE_LOGIN is set but no login is switched on' : 'open to everyone (set REQUIRE_LOGIN=1 to ask for a login first)'}`);
      console.log(`  Database      : ${dbLine}`);
      if (!mongo && onRailway && !env.LUDO_DB && !env.RAILWAY_VOLUME_MOUNT_PATH) {
        console.log('  ⚠ No volume is attached to this service: accounts, coins and friends will be wiped on every deploy. Add a volume in Railway.');
      }
      console.log(`  Website       : ${frontend ? `served from ${frontend}` : 'not served from here (hosted separately)'}`);
      console.log(`  Allowed sites : ${originCheck(env.FRONTEND_ORIGIN) ? env.FRONTEND_ORIGIN : 'any (set FRONTEND_ORIGIN to your website address to allow only that)'}`);
      if (env.RAILWAY_PUBLIC_DOMAIN) console.log(`  Server address: https://${env.RAILWAY_PUBLIC_DOMAIN}   ← BACKEND_URL for the website`);
      else if (!onRailway) {
        console.log(`  This computer : http://localhost:${PORT}`);
        for (const list of Object.values(os.networkInterfaces())) {
          for (const n of list || []) {
            if (n.family === 'IPv4' && !n.internal) console.log(`  Same Wi-Fi    : http://${n.address}:${PORT}`);
          }
        }
      }
      console.log('');
    });

    // Railway stops the old copy with SIGTERM on every deploy: save what is pending, then leave
    // the database closed cleanly.
    process.once('SIGTERM', () => {
      setTimeout(() => process.exit(0), 8000).unref();
      Promise.resolve(mongo && mongo.store.flush())
        .catch((err) => console.error('[mongo]', err.message))
        .then(() => close())
        .then(() => mongo && mongo.client.close())
        .then(() => process.exit(0));
    });
  })().catch((err) => {
    console.error(`\n  Could not start: ${env.MONGO_URI ? 'MongoDB — ' : ''}${err.message}\n`);
    process.exit(1);
  });
}

module.exports = { createServer };
