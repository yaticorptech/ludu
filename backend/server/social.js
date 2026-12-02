'use strict';
/**
 * Socket events for everything around the game: account, daily bonus, shop,
 * leaderboard, friends and invites. (The game itself lives in rooms.js.)
 */
const { handler } = require('./util');

const INVITE_GAP = 8000;
const OTP_PER_CONNECTION = 6;

class Social {
  constructor(rooms, accounts) {
    this.rooms = rooms;
    this.accounts = accounts;
    this.lastInvite = new Map(); // "from>to" -> time
  }

  online(id) {
    return this.rooms.sockets.has(id);
  }

  pushAccount(id) {
    const sock = this.rooms.sockets.get(id);
    const user = sock && this.accounts.user(id);
    if (user) sock.emit('acct', this.accounts.me(user));
  }

  /** Tell a player's online friends that something about them changed (came online, went offline…). */
  notifyFriends(id) {
    for (const fid of this.accounts.friendIds(id)) {
      const sock = this.rooms.sockets.get(fid);
      if (sock) sock.emit('friends:changed');
    }
  }

  friendList(id) {
    return this.accounts
      .friendList(id)
      .map((f) => ({ ...f, online: f.relation === 'friend' && this.online(f.id) }))
      .sort((a, b) => (a.relation === 'incoming' ? -1 : 0) - (b.relation === 'incoming' ? -1 : 0) || Number(b.online) - Number(a.online));
  }

  attach(socket) {
    const on = handler(socket);
    const id = socket.data.id;
    const acc = this.accounts;

    on('acct:daily', () => {
      const res = acc.claimDaily(id);
      if (res.ok) this.pushAccount(id);
      return res;
    });

    const shop = (action) => (p) => {
      const res = acc[action](id, p.item);
      if (res.ok) {
        this.pushAccount(id);
        this.rooms.refreshSeats(id); // a new dice shows up for everyone at the table
      }
      return res;
    };
    on('shop:buy', shop('buy'));
    on('shop:equip', shop('equip'));

    on('lb:get', (p) => ({ ok: true, rows: acc.leaderboard(id, p.scope === 'all' ? 'all' : 'friends') }));

    on('player:card', (p) => {
      const card = acc.card(id, String(p.id || ''));
      return card ? { ok: true, card: { ...card, online: this.online(card.id) } } : { error: 'Player not found' };
    });

    on('friend:list', () => ({ ok: true, friends: this.friendList(id) }));

    on('friend:add', (p) => {
      const target = p.code ? acc.byCode(p.code) : acc.user(String(p.id || ''));
      if (!target) return { error: p.code ? 'No player has that code' : 'Player not found' };
      const res = acc.friendRequest(id, target.id);
      if (res.ok) {
        const sock = this.rooms.sockets.get(target.id);
        if (sock) {
          sock.emit('friends:changed');
          if (res.accepted) sock.emit('notice', { text: `${socket.data.name} is now your friend 🤝` });
          else if (res.relation === 'outgoing') sock.emit('notice', { text: `${socket.data.name} sent you a friend request` });
        }
        res.name = target.name;
      }
      return res;
    });

    on('friend:accept', (p) => {
      const other = String(p.id || '');
      const res = acc.friendAccept(id, other);
      if (res.ok) {
        const sock = this.rooms.sockets.get(other);
        if (sock) {
          sock.emit('friends:changed');
          sock.emit('notice', { text: `${socket.data.name} accepted your friend request 🤝` });
        }
      }
      return res;
    });

    on('friend:remove', (p) => {
      const other = String(p.id || '');
      const res = acc.friendRemove(id, other);
      const sock = this.rooms.sockets.get(other);
      if (sock) sock.emit('friends:changed');
      return res;
    });

    on('friend:invite', (p) => this.invite(socket, String(p.id || '')));

    // ── login: only from the home screen, because the player's identity may change
    const notInRoom = () => (this.rooms.roomOf(id) ? { error: 'Leave the room first' } : null);
    on('acct:otp:request', (p) => {
      const blocked = notInRoom();
      if (blocked) return blocked;
      socket.data.otpAsked = (socket.data.otpAsked || 0) + 1;
      if (socket.data.otpAsked > OTP_PER_CONNECTION) return { error: 'Too many tries — please wait a while' };
      return acc.requestOtp(p.phone);
    });
    // 'number' mode: the number alone logs in, no code
    on('acct:phone', (p) => {
      const blocked = notInRoom();
      if (blocked) return blocked;
      socket.data.otpAsked = (socket.data.otpAsked || 0) + 1;
      if (socket.data.otpAsked > OTP_PER_CONNECTION) return { error: 'Too many tries — please wait a while' };
      const res = acc.phoneLogin({ userId: id, tokenHash: socket.data.tokenHash, phone: p.phone });
      if (res.ok && !res.switched) this.pushAccount(id);
      return res;
    });
    on('acct:otp:verify', (p) => {
      const res = notInRoom() || acc.verifyOtp({ userId: id, tokenHash: socket.data.tokenHash, phone: p.phone, code: p.code });
      if (res.ok && !res.switched) this.pushAccount(id);
      return res;
    });
    on('acct:google', async (p) => {
      const res = notInRoom() || (await acc.google({ userId: id, tokenHash: socket.data.tokenHash, credential: p.credential }));
      if (res.ok && !res.switched) this.pushAccount(id);
      return res;
    });
    on('acct:logout', () => notInRoom() || acc.logout(socket.data.tokenHash));

    socket.on('disconnect', () => {
      if (!this.online(id)) this.notifyFriends(id);
    });
    this.notifyFriends(id);
  }

  invite(socket, friendId) {
    const id = socket.data.id;
    const room = this.rooms.roomOf(id);
    if (!room || room.kind !== 'friends') return { error: 'Create a room first' };
    if (room.status !== 'lobby') return { error: 'The game has already started' };
    if (room.seats.some((s) => s && s.id === friendId)) return { error: 'They are already in the room' };
    if (!room.seats.some((s) => !s)) return { error: 'The room is full' };
    if (this.accounts.relation(id, friendId) !== 'friend') return { error: 'You are not friends yet' };
    const target = this.rooms.sockets.get(friendId);
    if (!target) return { error: 'They are offline right now' };
    const key = `${id}>${friendId}`;
    const now = Date.now();
    if (now - (this.lastInvite.get(key) || 0) < INVITE_GAP) return { error: 'Invite already sent — give them a moment' };
    this.lastInvite.set(key, now);
    if (this.lastInvite.size > 5000) this.lastInvite.clear();
    target.emit('invite', { from: { id, name: socket.data.name, avatar: socket.data.avatar }, code: room.code, mode: room.mode });
    return { ok: true };
  }
}

module.exports = { Social };
