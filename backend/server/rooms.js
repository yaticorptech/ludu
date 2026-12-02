'use strict';
/**
 * Rooms: lobby, seats, turn timers, computer players, chat (text / emoji / stickers / voice
 * messages) and the signalling for live voice talk.
 * The server is authoritative — clients only ever send "roll" and "move token N".
 */
const crypto = require('crypto');
const E = require('./engine');
const C = require('./catalog');
const { chooseMove } = require('./bot');
const { clamp, handler } = require('./util');

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
// Where people sit as they arrive, by table size: the second player sits opposite (and is your
// partner in team mode), the next ones fill the gaps.
const SEAT_ORDER = { 4: [0, 2, 1, 3], 6: [0, 3, 1, 4, 2, 5], 8: [0, 4, 2, 6, 1, 5, 3, 7] };
const SIZES = E.SIZES; // a table seats 4, 6 or 8
const sizeFor = (players) => SIZES.find((s) => s >= players) || SIZES[SIZES.length - 1];
const BOTS = ['Chitti', 'Bolt', 'Pixel', 'Gizmo', 'Sparky', 'Nano', 'Robo', 'Turbo'].map((name, i) => ({ name, avatar: C.BOT_AVATARS[i] }));
const LOCAL_NAMES = ['Red', 'Green', 'Yellow', 'Blue'];
const LOCAL_AVATARS = C.SEAT_AVATARS;

const MAX_TEXT = 240;
const MAX_VOICE_BYTES = 800 * 1024;
const MAX_VOICE_SEC = 30;
const CHAT_KEEP = 80;
const VOICE_KEEP = 40;
const AWAY_AFTER_MISSES = 2;

const MAX_SIGNAL = 16000; // one WebRTC offer/answer/candidate
const DEFAULT_ICE = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];

class RoomManager {
  constructor(io, opts = {}) {
    this.io = io;
    this.speed = opts.speed == null ? 1 : opts.speed; // animation/thinking delay multiplier (tests use ~0)
    this.turnMs = opts.turnMs == null ? 30000 : opts.turnMs;
    this.accounts = opts.accounts; // saved players: coins, stats, themes
    this.ice = opts.ice || DEFAULT_ICE; // helpers that let two phones find each other for live talk
    this.rooms = new Map(); // code -> room
    this.where = new Map(); // player id -> room code
    this.sockets = new Map(); // player id -> socket
    this.sweeper = setInterval(() => this.sweep(), 60000);
    this.sweeper.unref();
  }

  close() {
    clearInterval(this.sweeper);
    for (const room of this.rooms.values()) clearTimeout(room.timer);
    this.rooms.clear();
  }

  /* ------------------------------------------------------------ sockets */

  attach(socket) {
    const auth = socket.handshake.auth || {};
    if (typeof auth.token !== 'string' || auth.token.length < 16 || auth.token.length > 80) {
      socket.emit('fatal', { error: 'bad-auth' });
      socket.disconnect(true);
      return;
    }
    // the token is the device's secret; the account id it maps to is what other players see
    const { user, tokenHash } = this.accounts.identify(auth.token, { name: auth.name, avatar: auth.avatar });
    const id = user.id;
    socket.data.id = id;
    socket.data.tokenHash = tokenHash;
    socket.data.name = user.name;
    socket.data.avatar = user.avatar;
    socket.data.lastChat = 0;

    const old = this.sockets.get(id);
    if (old && old.id !== socket.id) {
      old.emit('replaced');
      old.disconnect(true);
    }
    this.sockets.set(id, socket);

    const on = handler(socket);

    on('profile', (p) => this.setProfile(socket, p));
    on('room:create', (p) => this.create(socket, p));
    on('room:join', (p) => this.join(socket, p.code));
    on('room:leave', () => this.leave(socket));
    on('room:seat', (p) => this.sit(socket, p.seat));
    on('room:bot', (p) => this.setBot(socket, p.seat, !!p.on));
    on('room:kick', (p) => this.kick(socket, p.seat));
    on('room:mode', (p) => this.setMode(socket, p.mode));
    on('room:size', (p) => this.setSize(socket, p.size));
    on('room:start', () => this.start(socket));
    on('room:again', () => this.again(socket));
    on('game:roll', () => this.roll(socket));
    on('game:move', (p) => this.move(socket, p.token));
    on('game:back', () => this.back(socket));
    on('chat:send', (p) => this.chat(socket, p));
    on('rtc:join', () => this.talkJoin(socket));
    on('rtc:leave', () => this.talkLeave(socket));
    on('rtc:mute', (p) => this.talkMute(socket, !!p.muted));
    on('rtc:signal', (p) => this.talkSignal(socket, p));
    socket.on('disconnect', () => this.disconnected(socket));

    socket.emit('me', { id, account: this.accounts.me(user), catalog: C.publicCatalog, auth: this.accounts.authInfo() });
    const code = this.where.get(id);
    if (code && this.rooms.has(code)) this.join(socket, code); // resume after refresh / reconnect
    else this.where.delete(id);
  }

  roomOf(id) {
    const code = this.where.get(id);
    return code ? this.rooms.get(code) : undefined;
  }

  humans(room) {
    return room.seats.filter((s) => s && !s.bot);
  }

  human(socket) {
    const user = this.accounts.user(socket.data.id);
    return {
      id: socket.data.id,
      name: socket.data.name,
      avatar: socket.data.avatar,
      dice: user ? user.dice : 'classic',
      bot: false,
      local: false,
      connected: true,
      away: false,
      missed: 0,
    };
  }

  bot(room) {
    const used = new Set(room.seats.filter((s) => s && s.bot).map((s) => s.name));
    const b = BOTS.find((x) => !used.has(x.name)) || BOTS[0];
    return { id: null, name: b.name, avatar: b.avatar, dice: 'classic', bot: true, local: false, connected: true, away: false, missed: 0 };
  }

  newCode() {
    for (;;) {
      let code = '';
      for (let i = 0; i < 4; i++) code += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
      if (!this.rooms.has(code)) return code;
    }
  }

  view(room) {
    return {
      code: room.code,
      kind: room.kind,
      mode: room.mode,
      size: room.seats.length, // seats at the table: 4, 6 or 8
      status: room.status,
      hostId: room.hostId,
      gameNo: room.gameNo,
      seats: room.seats.map(
        (s) =>
          s && {
            id: s.id,
            name: s.name,
            avatar: s.avatar,
            dice: s.dice,
            bot: s.bot,
            local: s.local,
            connected: s.connected,
            away: s.away,
          }
      ),
      talk: [...room.talk].map(([id, t]) => ({ id, muted: t.muted })), // who is on the live voice call
      game: room.game,
      turnEndsIn: room.deadline ? Math.max(0, room.deadline - Date.now()) : null,
      turnTotal: room.turnTotal,
    };
  }

  push(room, events = []) {
    this.io.to(room.code).emit('room:update', { room: this.view(room), events });
  }

  /* -------------------------------------------------------------- lobby */

  setProfile(socket, p) {
    const user = this.accounts.setProfile(socket.data.id, { name: p.name, avatar: p.avatar });
    socket.data.name = user.name;
    socket.data.avatar = user.avatar;
    socket.emit('acct', this.accounts.me(user));
    const room = this.roomOf(socket.data.id);
    if (room && room.kind === 'friends' && room.status === 'lobby') {
      const seat = room.seats.find((s) => s && s.id === socket.data.id);
      if (seat) {
        seat.name = socket.data.name;
        seat.avatar = socket.data.avatar;
        this.push(room);
      }
    }
  }

  create(socket, opts) {
    if (!this.accounts.mayPlay(socket.data.id)) return { error: 'Log in to play', login: true };
    this.leave(socket);
    const id = socket.data.id;
    const kind = ['friends', 'bots', 'local'].includes(opts.kind) ? opts.kind : 'friends';
    const mode = opts.mode === 'team' ? 'team' : 'classic';
    const room = {
      code: this.newCode(),
      kind,
      mode,
      hostId: id,
      status: 'lobby', // 'lobby' | 'playing' | 'over'
      seats: [null, null, null, null], // index = colour; a friends table can grow to 6 or 8 seats
      game: null,
      gameNo: 0,
      chat: [],
      voice: new Map(),
      talk: new Map(), // player id -> { muted } for everyone on the live voice call
      humansAtStart: 1,
      seq: 0,
      timer: null,
      deadline: null,
      turnTotal: 0,
      lastActive: Date.now(),
      emptySince: null,
    };

    if (kind === 'friends') {
      room.seats[0] = this.human(socket);
    } else {
      const n = mode === 'team' ? 4 : clamp(Math.floor(Number(opts.players)) || 2, 2, 4);
      const layout = n === 2 ? [0, 2] : n === 3 ? [0, 1, 2] : [0, 1, 2, 3];
      layout.forEach((c, i) => {
        if (kind === 'local') {
          room.seats[c] = { ...this.human(socket), name: LOCAL_NAMES[c], avatar: LOCAL_AVATARS[c], local: true };
        } else {
          room.seats[c] = i === 0 ? this.human(socket) : this.bot(room);
        }
      });
    }

    this.rooms.set(room.code, room);
    this.where.set(id, room.code);
    socket.join(room.code);
    if (kind === 'friends') this.push(room);
    else this.startGame(room);
    return { ok: true, code: room.code };
  }

  join(socket, rawCode) {
    const code = String(rawCode || '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 8);
    if (!this.accounts.mayPlay(socket.data.id)) return { error: 'Log in to play', login: true };
    const room = this.rooms.get(code);
    if (!room) return { error: 'Room not found — check the code' };
    const id = socket.data.id;

    const current = this.roomOf(id);
    if (current && current !== room) this.leave(socket);

    const mine = room.seats.filter((s) => s && !s.bot && s.id === id);
    if (mine.length) {
      for (const s of mine) {
        s.connected = true;
        s.away = false;
        s.missed = 0;
      }
    } else {
      if (room.kind !== 'friends') return { error: 'That is a private game' };
      if (room.status !== 'lobby') return { error: 'That game has already started' };
      // a full table makes room for one more, up to eight (team games stay at four)
      if (room.seats.every(Boolean) && room.mode !== 'team' && room.seats.length < 8) this.resize(room, room.seats.length + 2);
      const free = SEAT_ORDER[room.seats.length].find((i) => !room.seats[i]);
      if (free === undefined) return { error: 'Room is full' };
      room.seats[free] = this.human(socket);
      this.system(room, `${socket.data.name} joined`);
    }

    room.emptySince = null;
    room.lastActive = Date.now();
    this.where.set(id, code);
    socket.join(code);

    if (room.status === 'playing') {
      const turnSeat = room.seats[room.game.turn];
      if (!room.timer || (turnSeat && turnSeat.id === id)) this.plan(room, 0);
    }
    this.push(room);
    socket.emit('chat:history', this.historyFor(room, id)); // after the snapshot, so the client knows which room it is for
    return { ok: true, code };
  }

  leave(socket) {
    const id = socket.data.id;
    const room = this.roomOf(id);
    this.where.delete(id);
    if (!room) return { ok: true };
    socket.leave(room.code);
    socket.emit('room:left');
    this.talkDrop(room, id);

    if (room.kind !== 'friends') {
      this.destroy(room);
      return { ok: true };
    }

    const idx = room.seats.findIndex((s) => s && !s.bot && s.id === id);
    if (idx >= 0) {
      const seat = room.seats[idx];
      this.system(room, `${seat.name} left`);
      if (room.status === 'playing') {
        // walking out counts as a played game (and a loss); a computer finishes it for the others
        this.accounts.recordResult(id, { friends: room.humansAtStart >= 2, won: false, captures: room.game.players[idx].captures });
        socket.emit('acct', this.accounts.me(this.accounts.user(id)));
        room.seats[idx] = { ...seat, id: null, bot: true, avatar: BOTS[0].avatar, dice: 'classic', connected: true, away: false };
      } else {
        room.seats[idx] = null;
      }
    }
    if (this.humans(room).length === 0) {
      this.destroy(room);
      return { ok: true };
    }
    if (room.hostId === id) room.hostId = (this.humans(room).find((s) => s.connected) || this.humans(room)[0]).id;
    if (room.status === 'playing' && idx === room.game.turn) this.plan(room, 0);
    this.push(room);
    return { ok: true };
  }

  disconnected(socket) {
    const id = socket.data.id;
    if (this.sockets.get(id) !== socket) return; // replaced by a newer connection
    this.sockets.delete(id);
    const room = this.roomOf(id);
    if (!room) return;
    this.talkDrop(room, id);
    for (const s of room.seats) {
      if (s && !s.bot && s.id === id) {
        s.connected = false;
        s.offAt = Date.now();
      }
    }
    room.lastActive = Date.now();
    const anyoneHere = this.humans(room).some((s) => s.connected);
    if (!anyoneHere) {
      room.emptySince = Date.now();
      this.clearTimer(room); // pause until somebody comes back
    } else if (room.status === 'playing') {
      const turnSeat = room.seats[room.game.turn];
      if (turnSeat && turnSeat.id === id) this.plan(room, 0);
    }
    // the host keeps the room through a short drop (page refresh); sweep() hands it on if they stay away
    this.push(room);
  }

  destroy(room) {
    this.clearTimer(room);
    for (const s of room.seats) {
      if (s && s.id && this.where.get(s.id) === room.code) this.where.delete(s.id);
    }
    this.io.in(room.code).socketsLeave(room.code);
    this.rooms.delete(room.code);
  }

  hostLobby(socket) {
    const room = this.roomOf(socket.data.id);
    if (!room) return { error: 'You are not in a room' };
    if (room.kind !== 'friends') return { error: 'Not available in this game' };
    if (room.hostId !== socket.data.id) return { error: 'Only the host can do that' };
    if (room.status !== 'lobby') return { error: 'The game has already started' };
    return { room };
  }

  sit(socket, seatNo) {
    const room = this.roomOf(socket.data.id);
    if (!room || room.kind !== 'friends' || room.status !== 'lobby') return { error: 'Seats are locked' };
    const to = Number(seatNo);
    if (!Number.isInteger(to) || to < 0 || to >= room.seats.length) return { error: 'Bad seat' };
    if (room.seats[to]) return { error: 'That seat is taken' };
    const from = room.seats.findIndex((s) => s && s.id === socket.data.id);
    if (from < 0) return { error: 'You are not in this room' };
    room.seats[to] = room.seats[from];
    room.seats[from] = null;
    this.push(room);
  }

  setBot(socket, seatNo, on) {
    const { room, error } = this.hostLobby(socket);
    if (error) return { error };
    const i = Number(seatNo);
    if (!Number.isInteger(i) || i < 0 || i >= room.seats.length) return { error: 'Bad seat' };
    if (on) {
      if (room.seats[i]) return { error: 'That seat is taken' };
      room.seats[i] = this.bot(room);
    } else {
      if (!room.seats[i] || !room.seats[i].bot) return { error: 'No computer player there' };
      room.seats[i] = null;
    }
    this.push(room);
  }

  kick(socket, seatNo) {
    const { room, error } = this.hostLobby(socket);
    if (error) return { error };
    const seat = room.seats[Number(seatNo)];
    if (!seat || seat.bot || seat.id === socket.data.id) return { error: 'Cannot remove that player' };
    room.seats[Number(seatNo)] = null;
    this.where.delete(seat.id);
    this.talkDrop(room, seat.id);
    const s = this.sockets.get(seat.id);
    if (s) {
      s.leave(room.code);
      s.emit('kicked');
    }
    this.system(room, `${seat.name} was removed`);
    this.push(room);
  }

  setMode(socket, mode) {
    const { room, error } = this.hostLobby(socket);
    if (error) return { error };
    if (mode === 'team' && !this.resize(room, 4)) return { error: 'Team 2 v 2 is for four players — there are more at this table' };
    room.mode = mode === 'team' ? 'team' : 'classic';
    this.push(room);
  }

  /**
   * Change how many seats the table has (4, 6 or 8), keeping everybody in the order they sit in.
   * Seats that still exist keep their player; players on seats that disappear move to free ones.
   * False when the players do not fit.
   */
  resize(room, size) {
    if (!SIZES.includes(size)) return false;
    if (size === room.seats.length) return true;
    const moved = room.seats.slice(size).filter(Boolean);
    const seats = room.seats.slice(0, size);
    while (seats.length < size) seats.push(null);
    for (const s of moved) {
      const free = SEAT_ORDER[size].find((i) => !seats[i]);
      if (free === undefined) return false;
      seats[free] = s;
    }
    room.seats = seats;
    return true;
  }

  setSize(socket, size) {
    const { room, error } = this.hostLobby(socket);
    if (error) return { error };
    const to = Number(size);
    if (!SIZES.includes(to)) return { error: 'A table has 4, 6 or 8 seats' };
    if (to > 4 && room.mode === 'team') return { error: 'Team 2 v 2 is played at a table of four' };
    if (!this.resize(room, to)) return { error: 'Too many players for a smaller table' };
    this.push(room);
  }

  start(socket) {
    const { room, error } = this.hostLobby(socket);
    if (error) return { error };
    const n = room.seats.filter(Boolean).length;
    if (room.mode === 'team' && n !== 4) return { error: 'Team games need 4 players — add computer players or invite friends' };
    if (n < 2) return { error: 'Need at least 2 players' };
    this.fitTable(room);
    this.startGame(room);
  }

  /**
   * Before a game: the board is as small as the players allow (four or fewer play on the classic
   * board), so nobody walks around empty arms. Players keep their order around the table.
   */
  fitTable(room) {
    const players = room.seats.filter(Boolean);
    const size = sizeFor(players.length);
    if (size >= room.seats.length) return;
    const seats = Array(size).fill(null);
    const spots = players.length === 2 ? [0, size / 2] : players.map((_, i) => i);
    players.forEach((p, i) => (seats[spots[i]] = p));
    room.seats = seats;
  }

  again(socket) {
    const room = this.roomOf(socket.data.id);
    if (!room) return { error: 'You are not in a room' };
    if (room.hostId !== socket.data.id) return { error: 'Only the host can restart' };
    if (room.status !== 'over') return { error: 'The game is still running' };
    for (const s of room.seats) {
      if (s) {
        s.away = false;
        s.missed = 0;
      }
    }
    if (room.kind === 'friends') {
      room.status = 'lobby';
      room.game = null;
      this.push(room);
    } else {
      this.startGame(room);
    }
  }

  startGame(room) {
    const colors = room.seats.map((s, i) => (s ? i : -1)).filter((i) => i >= 0);
    room.game = E.createGame({ colors, teamMode: room.mode === 'team', arms: room.seats.length });
    room.humansAtStart = new Set(this.humans(room).map((s) => s.id)).size;
    room.gameNo++;
    room.status = 'playing';
    room.lastActive = Date.now();
    if (room.kind === 'friends') this.system(room, room.mode === 'team' ? 'Team game started — Red + Yellow vs Green + Blue' : 'Game started');
    const events = [{ type: 'start' }, { type: 'turn', color: room.game.turn }];
    this.plan(room, 700);
    this.push(room, events);
  }

  /* --------------------------------------------------------------- game */

  actor(socket) {
    const room = this.roomOf(socket.data.id);
    if (!room || room.status !== 'playing') return { error: 'No game in progress' };
    const seat = room.seats[room.game.turn];
    if (!seat || seat.bot || seat.id !== socket.data.id) return { error: 'Not your turn' };
    seat.missed = 0;
    seat.away = false;
    return { room };
  }

  roll(socket) {
    const { room, error } = this.actor(socket);
    if (error) return { error };
    const res = E.roll(room.game);
    if (!res.ok) return { error: res.error };
    this.advance(room, res.events);
  }

  move(socket, token) {
    const { room, error } = this.actor(socket);
    if (error) return { error };
    const res = E.move(room.game, Number(token));
    if (!res.ok) return { error: res.error };
    this.advance(room, res.events);
  }

  /** A player who was put on auto-play takes control again. */
  back(socket) {
    const room = this.roomOf(socket.data.id);
    if (!room || room.status !== 'playing') return;
    let changed = false;
    room.seats.forEach((s) => {
      if (s && !s.bot && s.id === socket.data.id && (s.away || s.missed)) {
        s.away = false;
        s.missed = 0;
        changed = true;
      }
    });
    if (!changed) return;
    const turnSeat = room.seats[room.game.turn];
    if (turnSeat && turnSeat.id === socket.data.id) this.plan(room, 0);
    this.push(room);
  }

  animMs(events, home) {
    let ms = 0;
    for (const e of events) {
      if (e.type === 'roll') ms += 800; // the dice rolls beside the player and is read
      else if (e.type === 'move') {
        ms += e.from === E.YARD ? 300 : (e.to - e.from) * 160 + 120;
        if (e.captures.length) ms += 520;
        else if (e.to === home) ms += 380;
      } else if (e.type === 'void' || e.type === 'nomove') ms += 650;
      else if (e.type === 'finish') ms += 600;
    }
    return ms;
  }

  advance(room, events) {
    room.lastActive = Date.now();
    if (room.game.over) {
      room.status = 'over';
      this.clearTimer(room);
      this.settle(room);
      if (room.kind === 'friends') this.system(room, this.resultLine(room));
    } else {
      this.plan(room, this.animMs(events, room.game.home));
    }
    this.push(room, events);
  }

  /** Game finished: save each real player's result and pay their coins. */
  settle(room) {
    if (room.kind === 'local') return; // one phone playing every seat is not a result worth saving
    const g = room.game;
    const friends = room.kind === 'friends' && room.humansAtStart >= 2;
    room.seats.forEach((seat, c) => {
      if (!seat || seat.bot || !seat.id || !g.players[c]) return;
      const pl = g.players[c];
      const won = g.teamMode ? E.teamOf(c) === g.winnerTeam : pl.rank === 1;
      const second = !g.teamMode && pl.rank === 2 && g.order.length >= 3;
      const reward = this.accounts.recordResult(seat.id, { friends, won, second, captures: pl.captures });
      const sock = this.sockets.get(seat.id);
      if (sock && reward) {
        sock.emit('reward', { ...reward, gameNo: room.gameNo, code: room.code });
        sock.emit('acct', this.accounts.me(this.accounts.user(seat.id)));
      }
    });
  }

  /** A player changed their name, avatar or dice: show it to the table. */
  refreshSeats(id) {
    const room = this.roomOf(id);
    const user = room && this.accounts.user(id);
    if (!user) return;
    let changed = false;
    for (const s of room.seats) {
      if (s && !s.bot && s.id === id && s.dice !== user.dice) {
        s.dice = user.dice;
        changed = true;
      }
    }
    if (changed) this.push(room);
  }

  resultLine(room) {
    const g = room.game;
    const name = (c) => room.seats[c].name;
    if (g.teamMode) {
      const w = g.order.filter((c) => E.teamOf(c) === g.winnerTeam);
      return `🏆 ${name(w[0])} & ${name(w[1])} win the game!`;
    }
    return `🏆 ${name(g.ranks[0])} wins the game!`;
  }

  clearTimer(room) {
    clearTimeout(room.timer);
    room.timer = null;
    room.deadline = null;
  }

  /** Decide what happens next: computer move, auto-move, or a countdown for a human. */
  plan(room, animMs) {
    this.clearTimer(room);
    const g = room.game;
    if (!g || g.over || room.status !== 'playing') return;
    if (!this.humans(room).some((s) => s.connected)) return; // nobody watching: pause

    const seat = room.seats[g.turn];
    const anim = animMs * this.speed;
    const later = (ms, fn) => {
      const gameNo = room.gameNo;
      room.timer = setTimeout(() => {
        room.timer = null;
        if (this.rooms.get(room.code) !== room || room.gameNo !== gameNo || room.status !== 'playing') return;
        try {
          fn();
        } catch (err) {
          console.error('[turn]', err);
        }
      }, ms);
    };

    // only one real choice -> play it without waiting for a tap
    if (g.phase === 'move') {
      const spots = new Set(g.movable.map((t) => g.players[g.moveColor].tokens[t]));
      if (spots.size === 1) return later(anim + 350 * this.speed, () => this.autoAct(room));
    }

    const absentHuman = !seat.bot && room.kind === 'friends' && (!seat.connected || seat.away);
    if (seat.bot || absentHuman) return later(anim + 500 * this.speed, () => this.autoAct(room));

    if (room.kind === 'friends' && this.turnMs > 0) {
      room.turnTotal = this.turnMs;
      room.deadline = Date.now() + anim + this.turnMs;
      later(anim + this.turnMs, () => {
        seat.missed++;
        if (seat.missed >= AWAY_AFTER_MISSES) seat.away = true;
        this.autoAct(room);
      });
    }
    // vs computer / pass & play: no clock, wait for the player
  }

  autoAct(room) {
    const g = room.game;
    const res = g.phase === 'roll' ? E.roll(g) : E.move(g, chooseMove(g));
    if (res.ok) this.advance(room, res.events);
  }

  /* --------------------------------------------------------------- chat */

  system(room, text) {
    const msg = { id: ++room.seq, kind: 'sys', scope: 'all', text, ts: Date.now() };
    this.keep(room, msg);
    this.io.to(room.code).emit('chat:msg', msg);
  }

  keep(room, msg) {
    room.chat.push(msg);
    if (room.chat.length > CHAT_KEEP) room.chat.splice(0, room.chat.length - CHAT_KEEP);
  }

  canSee(room, msg, id) {
    if (msg.scope === 'direct') return id === msg.from || id === msg.toId; // for one player only
    if (msg.scope !== 'team') return true;
    const seat = room.seats.findIndex((s) => s && !s.bot && s.id === id);
    return seat >= 0 && E.teamOf(seat) === msg.team;
  }

  historyFor(room, id) {
    return room.chat.filter((m) => this.canSee(room, m, id));
  }

  chat(socket, m) {
    const id = socket.data.id;
    const room = this.roomOf(id);
    if (!room) return { error: 'You are not in a room' };
    // chat is for games with friends; sending an emoji or sticker at a player also works against the computer
    if (room.kind !== 'friends' && !(room.kind === 'bots' && m.kind === 'throw')) return { error: 'Chat works in games with friends' };

    const now = Date.now();
    const gap = m.kind === 'voice' ? 1200 : m.kind === 'throw' ? 700 : 350;
    if (now - socket.data.lastChat < gap) return { error: 'Slow down a little' };

    const seatNo = room.seats.findIndex((s) => s && !s.bot && s.id === id);
    if (seatNo < 0) return { error: 'You are not in this room' };
    const seat = room.seats[seatNo];
    const teamChat = m.scope === 'team' && room.mode === 'team' && room.status !== 'lobby';
    // "direct": a message, emoji, sticker or voice clip for one player — nobody else gets it
    let direct = null;
    if (m.scope === 'direct' && m.kind !== 'throw') {
      const to = Number(m.to);
      const other = Number.isInteger(to) ? room.seats[to] : null;
      if (!other || other.bot || !other.id || other.id === id) return { error: 'Pick a player to send it to' };
      direct = { seat: to, id: other.id, name: other.name };
    }
    const msg = {
      id: ++room.seq,
      kind: m.kind,
      from: id,
      seat: seatNo,
      name: seat.name,
      avatar: seat.avatar,
      scope: direct ? 'direct' : teamChat ? 'team' : 'all',
      ts: now,
    };
    if (direct) Object.assign(msg, { to: direct.seat, toId: direct.id, toName: direct.name });
    else if (teamChat) msg.team = E.teamOf(seatNo);

    if (m.kind === 'text') {
      const text = String(m.text == null ? '' : m.text)
        .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (!text) return { error: 'Type a message first' };
      msg.text = [...text].slice(0, MAX_TEXT).join('');
    } else if (m.kind === 'react') {
      const text = String(m.text == null ? '' : m.text).trim();
      if (!text || text.length > 16 || [...text].length > 4) return { error: 'Bad emoji' };
      msg.text = text;
    } else if (m.kind === 'voice') {
      const buf = Buffer.isBuffer(m.audio) ? m.audio : m.audio instanceof ArrayBuffer ? Buffer.from(m.audio) : null;
      if (!buf || buf.length < 100) return { error: 'The recording was empty' };
      if (buf.length > MAX_VOICE_BYTES) return { error: 'Voice message is too long' };
      const mime = String(m.mime || '')
        .split(';')[0]
        .trim()
        .toLowerCase();
      if (!/^audio\/[a-z0-9.+-]{1,24}$/.test(mime)) return { error: 'Unsupported audio format' };
      const vid = crypto.randomBytes(12).toString('base64url');
      room.voice.set(vid, { buf, mime });
      while (room.voice.size > VOICE_KEEP) room.voice.delete(room.voice.keys().next().value);
      msg.url = `/v/${room.code}/${vid}`;
      msg.dur = clamp(Number(m.dur) || 0, 0, MAX_VOICE_SEC + 2);
    } else if (m.kind === 'sticker') {
      if (!C.STICKERS.some((s) => s.id === m.sticker)) return { error: 'Unknown sticker' };
      msg.sticker = m.sticker;
    } else if (m.kind === 'throw') {
      // something sent at one particular seat (a real player or a computer): a throwable, an emoji
      // or a sticker — everyone at the table watches it fly there
      const to = Number(m.to);
      if (!Number.isInteger(to) || !room.seats[to] || to === seatNo) return { error: 'Pick another player' };
      if (m.sticker != null) {
        if (!C.STICKERS.some((s) => s.id === m.sticker)) return { error: 'Unknown sticker' };
        msg.sticker = m.sticker;
      } else {
        if (!C.THROWS.includes(m.text) && !C.AIMS.includes(m.text)) return { error: 'You cannot throw that' };
        msg.text = m.text;
      }
      msg.to = to;
      msg.scope = 'all';
      delete msg.team;
    } else {
      return { error: 'Unknown message type' };
    }

    socket.data.lastChat = now;
    room.lastActive = now;
    if (msg.kind !== 'react' && msg.kind !== 'throw') this.keep(room, msg);

    if (msg.scope === 'team' || msg.scope === 'direct') {
      for (const s of room.seats) {
        if (!s || s.bot) continue;
        const sock = this.sockets.get(s.id);
        if (sock && this.canSee(room, msg, s.id)) sock.emit('chat:msg', msg);
      }
    } else {
      this.io.to(room.code).emit('chat:msg', msg);
    }
    return { ok: true, id: msg.id };
  }

  getVoice(code, vid) {
    const room = this.rooms.get(code);
    return room ? room.voice.get(vid) : undefined;
  }

  /* ---------------------------------------------------------- live talk */
  // The audio itself goes phone-to-phone (WebRTC). The server only keeps the list of who is on
  // the call and passes the short connection messages between two of them.

  talkJoin(socket) {
    const id = socket.data.id;
    const room = this.roomOf(id);
    if (!room || room.kind !== 'friends') return { error: 'Live talk works in games with friends' };
    if (!room.seats.some((s) => s && !s.bot && s.id === id)) return { error: 'You are not in this room' };
    const peers = [...room.talk.keys()].filter((p) => p !== id);
    room.talk.set(id, { muted: false });
    this.push(room);
    return { ok: true, peers, ice: this.ice }; // the newcomer calls everyone already on the call
  }

  talkLeave(socket) {
    const room = this.roomOf(socket.data.id);
    if (room) this.talkDrop(room, socket.data.id);
  }

  talkDrop(room, id) {
    if (!room.talk.delete(id)) return;
    this.io.to(room.code).emit('rtc:left', { id });
    if (this.rooms.get(room.code) === room) this.push(room);
  }

  talkMute(socket, muted) {
    const room = this.roomOf(socket.data.id);
    const me = room && room.talk.get(socket.data.id);
    if (!me || me.muted === muted) return;
    me.muted = muted;
    this.push(room);
  }

  talkSignal(socket, p) {
    const id = socket.data.id;
    const room = this.roomOf(id);
    const to = String(p.to || '');
    if (!room || !room.talk.has(id) || !room.talk.has(to) || to === id) return { error: 'Not on the call' };
    const data = p.data;
    if (!data || typeof data !== 'object' || JSON.stringify(data).length > MAX_SIGNAL) return { error: 'Bad signal' };
    const target = this.sockets.get(to);
    if (target) target.emit('rtc:signal', { from: id, data });
  }

  /* ------------------------------------------------------------ cleanup */

  sweep(now = Date.now()) {
    for (const room of [...this.rooms.values()]) {
      const empty = room.emptySince && now - room.emptySince > 10 * 60 * 1000;
      const stale = now - room.lastActive > 3 * 60 * 60 * 1000;
      if (empty || stale) {
        this.io.to(room.code).emit('room:closed');
        this.destroy(room);
        continue;
      }
      if (room.kind !== 'friends') continue;
      let changed = false;
      // hand the room to someone present if the host has been gone for a while
      const host = room.seats.find((s) => s && !s.bot && s.id === room.hostId);
      if (!host || (!host.connected && now - (host.offAt || 0) > 45 * 1000)) {
        const next = this.humans(room).find((s) => s.connected);
        if (next && next.id !== room.hostId) {
          room.hostId = next.id;
          changed = true;
        }
      }
      // free lobby seats of people who never came back
      if (room.status === 'lobby') {
        room.seats.forEach((s, i) => {
          if (s && !s.bot && !s.connected && s.id !== room.hostId && now - (s.offAt || 0) > 3 * 60 * 1000) {
            room.seats[i] = null;
            this.where.delete(s.id);
            changed = true;
          }
        });
      }
      if (changed) this.push(room);
    }
  }
}

module.exports = { RoomManager };
