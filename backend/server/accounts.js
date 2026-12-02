'use strict';
/**
 * Accounts: who a player is, their coins, stats, themes and friends — saved in SQLite.
 *
 * Every device gets a guest account automatically, so coins and stats work with no sign-up.
 * Logging in (phone code or Google) attaches that account to something the player can prove
 * again later, so they can get it back on a new phone.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const C = require('./catalog');
const { cleanName } = require('./util');

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const OTP_TTL = 5 * 60 * 1000;
const OTP_RESEND = 30 * 1000;
const OTP_TRIES = 5;
const OTP_HOURLY_CAP = 120; // phone logins per hour across all players: a stop on sending SMS in bulk, or trying numbers in bulk
const MAX_FRIENDS = 200;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  avatar TEXT NOT NULL,
  phone TEXT UNIQUE,
  google_sub TEXT UNIQUE,
  email TEXT,
  coins INTEGER NOT NULL,
  games INTEGER NOT NULL DEFAULT 0,
  wins INTEGER NOT NULL DEFAULT 0,
  captures INTEGER NOT NULL DEFAULT 0,
  bot_games INTEGER NOT NULL DEFAULT 0,
  bot_wins INTEGER NOT NULL DEFAULT 0,
  daily_day TEXT,
  daily_streak INTEGER NOT NULL DEFAULT 0,
  board TEXT NOT NULL DEFAULT 'classic',
  dice TEXT NOT NULL DEFAULT 'classic',
  owned TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  seen_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS devices (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS friends (
  user_id TEXT NOT NULL,
  friend_id TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, friend_id)
);
CREATE INDEX IF NOT EXISTS friends_in ON friends (friend_id, status);
CREATE TABLE IF NOT EXISTS otps (
  phone TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  tries INTEGER NOT NULL DEFAULT 0,
  sent_at INTEGER NOT NULL
);
`;

/** "+919876543210" from the ways people type a number; 10 digits are taken as Indian. */
function normalizePhone(raw) {
  const s = String(raw == null ? '' : raw).replace(/[\s\-().]/g, '');
  if (/^\d{10}$/.test(s)) return `+91${s}`;
  if (/^0\d{10}$/.test(s)) return `+91${s.slice(1)}`;
  if (/^91\d{10}$/.test(s)) return `+${s}`;
  if (/^\+\d{8,15}$/.test(s)) return s;
  return null;
}

const maskPhone = (p) => (p ? `${p.slice(0, 3)} ••••• ${p.slice(-4)}` : null);

/** Ask Google whether this sign-in token is genuine and meant for our app. */
async function verifyGoogleToken(credential, clientId) {
  const res = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`);
  if (!res.ok) return null;
  const p = await res.json();
  if (p.aud !== clientId) return null;
  if (!['accounts.google.com', 'https://accounts.google.com'].includes(p.iss)) return null;
  if (Number(p.exp) * 1000 < Date.now()) return null;
  return p.sub ? { sub: String(p.sub), email: p.email || null } : null;
}

/** SMS through Twilio's REST API (used only when the TWILIO_* settings are present). */
function twilioSender({ sid, token, from }) {
  return async (to, body) => {
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ To: to, From: from, Body: body }),
    });
    if (!res.ok) throw new Error(`SMS provider answered ${res.status}`);
  };
}

class Accounts {
  /**
   * @param {object} opts
   * @param {string} [opts.file]     SQLite file, or ':memory:' (default) for tests
   * @param {'sms'|'number'|'demo'|'off'} [opts.otpMode]  phone login. Off unless asked for.
   *   'sms' sends a code to the number. 'number' asks for no code: the number alone logs in, so
   *   it does not prove whose number it is. 'demo' shows the code on screen instead of sending
   *   an SMS — for trying things out, never for a public site.
   * @param {boolean} [opts.requireLogin]  only players who have logged in may play. Ignored when
   *   no login is switched on, so that nobody is locked out.
   */
  constructor(opts = {}) {
    const file = opts.file || ':memory:';
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    if (file !== ':memory:') this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec(SCHEMA);
    this.stmts = new Map();
    // Avatars used to be emoji and are pictures now: accounts from before get a picture.
    for (const u of this.all(`SELECT id FROM users WHERE avatar NOT IN (${C.AVATARS.map(() => '?').join(',')})`, ...C.AVATARS)) {
      this.run('UPDATE users SET avatar = ? WHERE id = ?', C.randomAvatar(), u.id);
    }
    this.now = opts.now || (() => Date.now());
    this.tz = opts.tz || 'Asia/Kolkata';
    this.otpMode = ['demo', 'sms', 'number', 'off'].includes(opts.otpMode) ? opts.otpMode : 'off';
    this.otpHourlyCap = opts.otpHourlyCap || OTP_HOURLY_CAP;
    this.otpSent = []; // times of recent code requests
    this.sms = opts.sms || null;
    if (this.otpMode === 'sms' && !this.sms) this.otpMode = 'off';
    this.googleClientId = opts.googleClientId || null;
    this.requireLogin = !!opts.requireLogin && (this.otpMode !== 'off' || !!this.googleClientId);
    this.verifyGoogle = opts.verifyGoogle || verifyGoogleToken;
    this.dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: this.tz, year: 'numeric', month: '2-digit', day: '2-digit' });
  }

  close() {
    this.stmts.clear();
    this.db.close();
  }

  stmt(sql) {
    let s = this.stmts.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this.stmts.set(sql, s);
    }
    return s;
  }
  get(sql, ...args) {
    return this.stmt(sql).get(...args);
  }
  all(sql, ...args) {
    return this.stmt(sql).all(...args);
  }
  run(sql, ...args) {
    const out = this.stmt(sql).run(...args);
    if (this.onWrite) this.onWrite(sql); // lets a permanent store (MongoDB) know something changed
    return out;
  }

  /* ------------------------------------------------------------ identity */

  user(id) {
    return id ? this.get('SELECT * FROM users WHERE id = ?', String(id)) : undefined;
  }

  createUser(profile = {}) {
    const now = this.now();
    for (;;) {
      const id = crypto.randomBytes(9).toString('base64url');
      let code = '';
      for (let i = 0; i < 6; i++) code += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
      if (this.get('SELECT 1 AS x FROM users WHERE id = ? OR code = ?', id, code)) continue;
      this.run(
        'INSERT INTO users (id, code, name, avatar, coins, created_at, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        id,
        code,
        cleanName(profile.name),
        C.isAvatar(profile.avatar) ? profile.avatar : C.randomAvatar(),
        C.START_COINS,
        now,
        now
      );
      return this.user(id);
    }
  }

  /** The account behind a device's secret token; a new guest account the first time. */
  identify(token, profile) {
    const tokenHash = sha(token);
    let user = this.get('SELECT u.* FROM devices d JOIN users u ON u.id = d.user_id WHERE d.token_hash = ?', tokenHash);
    if (!user) {
      user = this.createUser(profile);
      this.run('INSERT OR REPLACE INTO devices (token_hash, user_id, created_at) VALUES (?, ?, ?)', tokenHash, user.id, this.now());
    } else {
      this.run('UPDATE users SET seen_at = ? WHERE id = ?', this.now(), user.id);
    }
    return { user, tokenHash };
  }

  /** A new name and picture. A picture that is not in the catalog leaves the current one as it is. */
  setProfile(id, profile) {
    this.run('UPDATE users SET name = ? WHERE id = ?', cleanName(profile.name), id);
    if (C.isAvatar(profile.avatar)) this.run('UPDATE users SET avatar = ? WHERE id = ?', profile.avatar, id);
    return this.user(id);
  }

  /** Everything the player's own phone needs to know about their account. */
  me(user) {
    return {
      id: user.id,
      code: user.code,
      name: user.name,
      avatar: user.avatar,
      coins: user.coins,
      stats: { games: user.games, wins: user.wins, captures: user.captures, botGames: user.bot_games, botWins: user.bot_wins },
      board: user.board,
      dice: user.dice,
      owned: JSON.parse(user.owned),
      linked: { phone: maskPhone(user.phone), google: user.google_sub ? user.email || true : null },
      daily: this.dailyStatus(user),
    };
  }

  authInfo() {
    return { phone: this.otpMode, google: this.googleClientId, required: this.requireLogin };
  }

  /** May this player sit down at a game? (Everyone, unless this server wants a login first.) */
  mayPlay(id) {
    if (!this.requireLogin) return true;
    const u = this.user(id);
    return !!(u && (u.phone || u.google_sub));
  }

  /* ------------------------------------------------- coins, bonus, shop */

  day(offsetDays = 0) {
    return this.dayFmt.format(new Date(this.now() + offsetDays * 86400000));
  }

  dailyStatus(user) {
    if (user.daily_day === this.day()) return { available: false, streak: user.daily_streak, amounts: C.REWARDS.daily };
    const streak = user.daily_day === this.day(-1) ? user.daily_streak + 1 : 1;
    const day = ((streak - 1) % C.REWARDS.daily.length) + 1;
    return { available: true, streak, day, amount: C.REWARDS.daily[day - 1], amounts: C.REWARDS.daily };
  }

  claimDaily(id) {
    const user = this.user(id);
    if (!user) return { error: 'Account not found' };
    const d = this.dailyStatus(user);
    if (!d.available) return { error: 'Already collected today — come back tomorrow' };
    this.run('UPDATE users SET coins = coins + ?, daily_day = ?, daily_streak = ? WHERE id = ?', d.amount, this.day(), d.streak, id);
    return { ok: true, amount: d.amount, day: d.day, coins: user.coins + d.amount };
  }

  owns(user, it) {
    return it.price === 0 || JSON.parse(user.owned).includes(it.key);
  }

  buy(id, key) {
    const user = this.user(id);
    const it = C.item(key);
    if (!user || !it) return { error: 'That item does not exist' };
    if (this.owns(user, it)) return { error: 'You already own this' };
    if (user.coins < it.price) return { error: `You need ${it.price - user.coins} more coins` };
    const owned = JSON.parse(user.owned).concat(it.key);
    // `it.type` is 'board' or 'dice' (from our own catalog), which are also the column names
    this.run(`UPDATE users SET coins = coins - ?, owned = ?, ${it.type} = ? WHERE id = ?`, it.price, JSON.stringify(owned), it.id, id);
    return { ok: true, item: it.key };
  }

  equip(id, key) {
    const user = this.user(id);
    const it = C.item(key);
    if (!user || !it) return { error: 'That item does not exist' };
    if (!this.owns(user, it)) return { error: 'Buy it first' };
    this.run(`UPDATE users SET ${it.type} = ? WHERE id = ?`, it.id, id);
    return { ok: true, item: it.key };
  }

  /**
   * Save the outcome of one finished game and pay the coins for it.
   * `friends` games (two or more real people) count for the ranking; games against the
   * computer are tracked separately and pay less.
   */
  recordResult(id, { friends, won, second, captures = 0 }) {
    const user = this.user(id);
    if (!user) return null;
    const R = C.REWARDS;
    const lines = [];
    if (friends) lines.push(won ? { label: 'Win', coins: R.friends.win } : second ? { label: '2nd place', coins: R.friends.second } : { label: 'Played', coins: R.friends.play });
    else lines.push(won ? { label: 'Win vs computer', coins: R.bots.win } : { label: 'Played', coins: R.bots.play });
    const caps = Math.max(0, Math.floor(captures) || 0);
    if (caps) lines.push({ label: `${caps} capture${caps === 1 ? '' : 's'}`, coins: Math.min(R.maxCaptureBonus, caps * R.capture) });
    const earned = lines.reduce((n, l) => n + l.coins, 0);
    if (friends) {
      this.run('UPDATE users SET coins = coins + ?, games = games + 1, wins = wins + ?, captures = captures + ? WHERE id = ?', earned, won ? 1 : 0, caps, id);
    } else {
      this.run('UPDATE users SET coins = coins + ?, bot_games = bot_games + 1, bot_wins = bot_wins + ? WHERE id = ?', earned, won ? 1 : 0, id);
    }
    return { earned, lines, coins: user.coins + earned, won: !!won, ranked: !!friends };
  }

  /* ------------------------------------------------------------- friends */

  relation(a, b) {
    const out = this.get('SELECT status FROM friends WHERE user_id = ? AND friend_id = ?', a, b);
    if (out && out.status === 'accepted') return 'friend';
    if (out) return 'outgoing';
    const inc = this.get('SELECT status FROM friends WHERE user_id = ? AND friend_id = ?', b, a);
    return inc ? 'incoming' : 'none';
  }

  byCode(code) {
    const c = String(code == null ? '' : code)
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');
    return c ? this.get('SELECT * FROM users WHERE code = ?', c) : undefined;
  }

  friendIds(id) {
    return this.all("SELECT friend_id FROM friends WHERE user_id = ? AND status = 'accepted'", id).map((r) => r.friend_id);
  }

  acceptPair(a, b) {
    const now = this.now();
    this.run("INSERT OR REPLACE INTO friends (user_id, friend_id, status, created_at) VALUES (?, ?, 'accepted', ?)", a, b, now);
    this.run("INSERT OR REPLACE INTO friends (user_id, friend_id, status, created_at) VALUES (?, ?, 'accepted', ?)", b, a, now);
  }

  /** Ask someone to be friends. If they had already asked us, we are friends straight away. */
  friendRequest(a, b) {
    if (a === b) return { error: 'That is you!' };
    if (!this.user(b)) return { error: 'Player not found' };
    const rel = this.relation(a, b);
    if (rel === 'friend') return { ok: true, relation: 'friend' };
    if (rel === 'outgoing') return { ok: true, relation: 'outgoing' };
    if (rel === 'incoming') {
      this.acceptPair(a, b);
      return { ok: true, relation: 'friend', accepted: true };
    }
    if (this.get('SELECT COUNT(*) AS n FROM friends WHERE user_id = ?', a).n >= MAX_FRIENDS) return { error: 'Your friends list is full' };
    this.run("INSERT INTO friends (user_id, friend_id, status, created_at) VALUES (?, ?, 'pending', ?)", a, b, this.now());
    return { ok: true, relation: 'outgoing' };
  }

  friendAccept(a, b) {
    if (this.relation(a, b) !== 'incoming') return { error: 'No request from that player' };
    this.acceptPair(a, b);
    return { ok: true, relation: 'friend' };
  }

  friendRemove(a, b) {
    this.run('DELETE FROM friends WHERE (user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)', a, b, b, a);
    return { ok: true, relation: 'none' };
  }

  friendList(id) {
    const out = this.all(
      'SELECT u.id, u.name, u.avatar, u.wins, u.games, f.status FROM friends f JOIN users u ON u.id = f.friend_id WHERE f.user_id = ? ORDER BY u.name COLLATE NOCASE',
      id
    ).map((r) => ({ id: r.id, name: r.name, avatar: r.avatar, wins: r.wins, games: r.games, relation: r.status === 'accepted' ? 'friend' : 'outgoing' }));
    const inc = this.all(
      "SELECT u.id, u.name, u.avatar, u.wins, u.games FROM friends f JOIN users u ON u.id = f.user_id WHERE f.friend_id = ? AND f.status = 'pending' ORDER BY f.created_at DESC",
      id
    ).map((r) => ({ id: r.id, name: r.name, avatar: r.avatar, wins: r.wins, games: r.games, relation: 'incoming' }));
    return inc.concat(out);
  }

  /** What one player may see about another. */
  card(viewerId, targetId) {
    const u = this.user(targetId);
    if (!u) return null;
    return { id: u.id, name: u.name, avatar: u.avatar, games: u.games, wins: u.wins, captures: u.captures, relation: viewerId === u.id ? 'self' : this.relation(viewerId, u.id) };
  }

  /* --------------------------------------------------------- leaderboard */

  leaderboard(id, scope) {
    const order = 'ORDER BY wins DESC, (wins * 1.0 / MAX(games, 1)) DESC, captures DESC, name COLLATE NOCASE';
    const cols = 'id, name, avatar, games, wins, captures';
    let rows;
    if (scope === 'all') {
      rows = this.all(`SELECT ${cols} FROM users WHERE games > 0 ${order} LIMIT 50`);
    } else {
      const ids = [id, ...this.friendIds(id)];
      rows = this.all(`SELECT ${cols} FROM users WHERE id IN (${ids.map(() => '?').join(',')}) ${order}`, ...ids);
    }
    const out = rows.map((r, i) => ({ rank: i + 1, id: r.id, name: r.name, avatar: r.avatar, games: r.games, wins: r.wins, captures: r.captures, me: r.id === id }));
    if (scope === 'all' && !out.some((r) => r.me)) {
      const u = this.user(id);
      if (u) {
        const ahead = u.games > 0 ? this.get('SELECT COUNT(*) AS n FROM users WHERE games > 0 AND wins > ?', u.wins).n : null;
        out.push({ rank: ahead == null ? null : ahead + 1, id: u.id, name: u.name, avatar: u.avatar, games: u.games, wins: u.wins, captures: u.captures, me: true });
      }
    }
    return out;
  }

  /* --------------------------------------------------------------- login */

  /** Counts a phone login against the hourly cap; false once the cap is reached. */
  loginAllowed() {
    const now = this.now();
    this.otpSent = this.otpSent.filter((t) => now - t < 3600000);
    if (this.otpSent.length >= this.otpHourlyCap) return false;
    this.otpSent.push(now);
    return true;
  }

  /**
   * 'number' mode: the mobile number alone is the login, no code is sent. The first phone to use
   * a number saves its account to it; any phone that types the number afterwards gets that account.
   */
  phoneLogin({ userId, tokenHash, phone: rawPhone }) {
    if (this.otpMode !== 'number') return { error: this.otpMode === 'off' ? 'Phone login is not switched on yet' : 'Ask for a login code first' };
    const phone = normalizePhone(rawPhone);
    if (!phone) return { error: 'Enter a valid mobile number' };
    if (!this.loginAllowed()) return { error: 'Too many login requests right now — please try again later' };
    return this.link('phone', phone, userId, tokenHash);
  }

  async requestOtp(rawPhone) {
    if (this.otpMode === 'off') return { error: 'Phone login is not switched on yet' };
    if (this.otpMode === 'number') return { error: 'No code is needed — log in with your number' };
    const phone = normalizePhone(rawPhone);
    if (!phone) return { error: 'Enter a valid mobile number' };
    const now = this.now();
    const prev = this.get('SELECT sent_at FROM otps WHERE phone = ?', phone);
    if (prev && now - prev.sent_at < OTP_RESEND) return { error: 'Please wait a few seconds before asking again' };
    if (!this.loginAllowed()) return { error: 'Too many login requests right now — please try again later' };
    const code = String(crypto.randomInt(100000, 1000000));
    this.run('INSERT OR REPLACE INTO otps (phone, code_hash, expires_at, tries, sent_at) VALUES (?, ?, ?, 0, ?)', phone, sha(`${phone}:${code}`), now + OTP_TTL, now);
    if (this.otpMode === 'sms') {
      try {
        await this.sms(phone, `${code} is your Ludo Katte login code. It is valid for 5 minutes.`);
      } catch (err) {
        console.error('[sms]', err.message);
        this.run('DELETE FROM otps WHERE phone = ?', phone);
        return { error: 'Could not send the SMS — try again shortly' };
      }
      return { ok: true, phone: maskPhone(phone) };
    }
    console.log(`[demo OTP] ${phone} -> ${code}`);
    return { ok: true, phone: maskPhone(phone), demoCode: code };
  }

  verifyOtp({ userId, tokenHash, phone: rawPhone, code }) {
    const phone = normalizePhone(rawPhone);
    const row = phone && this.get('SELECT * FROM otps WHERE phone = ?', phone);
    if (!row) return { error: 'Ask for a code first' };
    if (this.now() > row.expires_at) return { error: 'That code has expired — ask for a new one' };
    if (row.tries >= OTP_TRIES) return { error: 'Too many wrong tries — ask for a new code' };
    if (sha(`${phone}:${String(code == null ? '' : code).trim()}`) !== row.code_hash) {
      this.run('UPDATE otps SET tries = tries + 1 WHERE phone = ?', phone);
      return { error: 'Wrong code' };
    }
    this.run('DELETE FROM otps WHERE phone = ?', phone);
    return this.link('phone', phone, userId, tokenHash);
  }

  async google({ userId, tokenHash, credential }) {
    if (!this.googleClientId) return { error: 'Google login is not switched on yet' };
    let info = null;
    try {
      info = await this.verifyGoogle(String(credential || ''), this.googleClientId);
    } catch (err) {
      console.error('[google]', err.message);
    }
    if (!info) return { error: 'Google could not confirm that login' };
    return this.link('google_sub', info.sub, userId, tokenHash, info.email);
  }

  /**
   * Attach a phone number / Google account. If it already belongs to a saved account,
   * this device switches over to that account; otherwise it is added to the current one.
   */
  link(field, value, userId, tokenHash, email) {
    const existing = this.get(`SELECT id FROM users WHERE ${field} = ?`, value); // field is 'phone' or 'google_sub', never user input
    if (existing && existing.id !== userId) {
      this.run('UPDATE devices SET user_id = ? WHERE token_hash = ?', existing.id, tokenHash);
      return { ok: true, switched: true };
    }
    if (field === 'google_sub') this.run('UPDATE users SET google_sub = ?, email = ? WHERE id = ?', value, email || null, userId);
    else this.run('UPDATE users SET phone = ? WHERE id = ?', value, userId);
    return { ok: true, switched: false };
  }

  /** Forget this device; next time it opens the game it starts as a fresh guest. */
  logout(tokenHash) {
    this.run('DELETE FROM devices WHERE token_hash = ?', tokenHash);
    return { ok: true };
  }
}

module.exports = { Accounts, normalizePhone, maskPhone, twilioSender, verifyGoogleToken };
