// Friends: add by code or from a game, see who is online, invite with one tap.
import { $, S, h, toast, ask, mySeat, avatar } from './state.js';
import { modal, closeModal, modalOpen, copyText } from './ui.js';
import { sfx } from './sound.js';
import { throwAt, stickerAt, stickerEl, openTo } from './chat.js';

let friends = [];

/** Ask the server for my friends; updates the red badge and the list if it is open. */
export async function reload() {
  const res = await ask('friend:list');
  if (res.error) return;
  friends = res.friends;
  const waiting = friends.filter((f) => f.relation === 'incoming').length;
  for (const badge of [$('#fr-badge')]) {
    badge.hidden = waiting === 0;
    badge.textContent = String(waiting);
  }
  if (modalOpen('friends')) paint();
}

async function invite(f) {
  const r = S.room;
  if (r && (r.kind !== 'friends' || r.status !== 'lobby')) return toast('Finish this game first, then invite');
  if (!r) {
    const made = await ask('room:create', { kind: 'friends', mode: 'classic' });
    if (made.error) return toast(made.error);
  }
  const res = await ask('friend:invite', { id: f.id });
  if (res.error) return toast(res.error);
  closeModal('friends');
  toast(`Invite sent to ${f.name} 📨`);
}

async function act(event, f, done) {
  const res = await ask(event, { id: f.id });
  if (res.error) toast(res.error);
  else if (done) toast(done);
  reload();
}

function row(f) {
  const el = h('div', { class: `fr-row${f.online ? ' on' : ''}` }, avatar(f.avatar, 'sm'));
  const sub = f.relation === 'incoming' ? 'wants to be friends' : f.relation === 'outgoing' ? 'request sent' : f.online ? 'online' : 'offline';
  el.append(h('div', { class: 'who' }, h('strong', { text: f.name }), h('small', { text: sub })));
  if (f.relation === 'incoming') {
    el.append(
      h('button', { class: 'mini ok', text: 'Accept', onclick: () => act('friend:accept', f, `You and ${f.name} are now friends 🤝`) }),
      h('button', { class: 'mini alt', text: '✕', 'aria-label': `Decline ${f.name}`, onclick: () => act('friend:remove', f) })
    );
  } else if (f.relation === 'friend') {
    el.append(
      h('button', { class: 'mini ok', text: 'Invite', disabled: !f.online, onclick: () => invite(f) }),
      h('button', {
        class: 'mini alt',
        text: '✕',
        'aria-label': `Remove ${f.name}`,
        onclick: () => window.confirm(`Remove ${f.name} from your friends?`) && act('friend:remove', f),
      })
    );
  } else {
    el.append(h('button', { class: 'mini alt', text: 'Cancel', onclick: () => act('friend:remove', f) }));
  }
  return el;
}

function paint() {
  const box = $('#friends-list');
  if (!box) return;
  if (!friends.length) {
    box.replaceChildren(h('p', { class: 'hint', text: 'No friends yet. Share your code, or tap a player during a game and choose “Add friend”.' }));
    return;
  }
  box.replaceChildren(...friends.map(row));
}

export function openFriends() {
  const a = S.acct;
  const input = h('input', { class: 'code-in small', maxlength: 6, placeholder: 'CODE', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', 'aria-label': "Friend's code" });
  input.addEventListener('input', () => (input.value = input.value.toUpperCase().replace(/[^A-Z0-9]/g, '')));
  const add = async () => {
    if (input.value.length < 6) return toast('Friend codes have 6 letters');
    const res = await ask('friend:add', { code: input.value });
    if (res.error) return toast(res.error);
    input.value = '';
    toast(res.relation === 'friend' ? `You and ${res.name} are now friends 🤝` : `Friend request sent to ${res.name}`);
    reload();
  };
  input.addEventListener('keydown', (e) => e.key === 'Enter' && add());
  const shareText = `Add me on Ludo Katte! My friend code is ${a ? a.code : ''}\n${location.origin}`;

  modal(
    'Friends 👫',
    h(
      'div',
      { class: 'opts' },
      h(
        'div',
        { class: 'my-code' },
        h('div', null, h('small', { text: 'MY FRIEND CODE' }), h('b', { id: 'my-code', text: a ? a.code : '······' })),
        h('button', { class: 'mini alt', text: 'Copy', onclick: () => copyText(a.code, () => toast('Friend code copied')) }),
        h('button', { class: 'mini ok', text: 'WhatsApp', onclick: () => window.open(`https://wa.me/?text=${encodeURIComponent(shareText)}`, '_blank', 'noopener') })
      ),
      h('div', { class: 'add-row' }, input, h('button', { class: 'btn primary', text: 'Add friend', onclick: add })),
      h('div', { class: 'fr-list', id: 'friends-list' }, h('p', { class: 'hint', text: 'Loading…' }))
    ),
    { id: 'friends' }
  );
  reload();
}

/** A friend tapped "Invite" for me. */
export function onInvite(inv, join) {
  if (S.room && S.room.status === 'playing') return toast(`${inv.from.name} invited you to a game`, 3500);
  sfx.turn();
  if (navigator.vibrate) navigator.vibrate([60, 40, 60]);
  modal(
    'Game invite 🎲',
    h(
      'div',
      { class: 'opts' },
      h('div', { class: 'acct-head' }, avatar(inv.from.avatar, 'big'), h('div', null, h('strong', { text: inv.from.name }), h('div', { class: 'code-row', text: inv.mode === 'team' ? 'invites you to a Team 2 v 2 game' : 'invites you to play' }))),
      h('button', {
        class: 'btn primary big',
        id: 'invite-join',
        text: 'Join game',
        onclick: () => {
          closeModal('invite');
          join(inv.code);
        },
      }),
      h('button', { class: 'btn ghost', text: 'Not now', onclick: () => closeModal('invite') })
    ),
    { id: 'invite' }
  );
}

/** Tap a player at the table: their record, add as friend, and emoji, stickers and things to send at them. */
export async function openCard(seatNo) {
  const r = S.room;
  const s = r && r.seats[seatNo];
  if (!s || r.kind === 'local') return;
  const me = mySeat();
  const isMe = seatNo === me;
  const info = h('div', { class: 'code-row', text: s.bot ? 'Computer player' : '…' });
  const actions = h('div', { class: 'card-acts' });
  const body = h('div', { class: 'opts' }, h('div', { class: 'acct-head' }, avatar(s.avatar, `big c${seatNo}`), h('div', null, h('strong', { text: s.name + (isMe ? ' (you)' : '') }), info)), actions);

  if (!isMe && me >= 0 && !s.bot && s.id) {
    body.append(
      h('button', {
        class: 'btn primary',
        id: 'card-message',
        text: `💬 Message ${s.name} only`,
        onclick: () => {
          closeModal('card');
          openTo(seatNo);
        },
      }),
      h('p', { class: 'hint', text: 'Messages, emoji, stickers and voice that only this player sees.' })
    );
  }
  if (!isMe && me >= 0 && S.catalog) {
    const send = (fn, what) => () => {
      closeModal('card');
      fn(seatNo, what);
    };
    const stickers = (pack) =>
      S.catalog.stickers.filter((st) => (st.pack === 'tulu') === (pack === 'tulu')).map((st) => h('button', { type: 'button', 'aria-label': `Send sticker: ${st.text}`, onclick: send(stickerAt, st.id) }, stickerEl(st.id)));
    const grids = { fun: h('div', { class: 'sticker-grid', id: 'card-stickers' }, stickers('fun')), tulu: h('div', { class: 'sticker-grid wide', hidden: true }, stickers('tulu')) };
    const tabs = h(
      'div',
      { class: 'seg small' },
      [
        ['fun', 'Stickers'],
        ['tulu', 'ತುಳು Tulu'],
      ].map(([key, label], i) =>
        h('button', {
          type: 'button',
          class: i ? '' : 'on',
          text: label,
          onclick: (e) => {
            for (const b of tabs.children) b.classList.toggle('on', b === e.target);
            for (const [k, g] of Object.entries(grids)) g.hidden = k !== key;
          },
        })
      )
    );
    body.append(
      h('small', { class: 'label', text: `SEND TO ${s.name.toUpperCase()}` }),
      h('div', { class: 'throw-row', id: 'card-emoji' }, (S.catalog.aims || []).map((e) => h('button', { text: e, 'aria-label': `Send ${e}`, onclick: send(throwAt, e) }))),
      tabs,
      grids.fun,
      grids.tulu,
      h('small', { class: 'label', text: `THROW AT ${s.name.toUpperCase()}` }),
      h(
        'div',
        { class: 'throw-row' },
        S.catalog.throws.map((e) =>
          h('button', {
            text: e,
            'aria-label': `Throw ${e}`,
            onclick: () => {
              closeModal('card');
              throwAt(seatNo, e);
            },
          })
        )
      )
    );
  }
  modal(isMe ? 'You' : 'Player', body, { id: 'card' });

  if (s.bot || !s.id) return;
  const res = await ask('player:card', { id: s.id });
  if (res.error || !modalOpen('card')) return;
  const c = res.card;
  info.textContent = `🏆 ${c.wins} win${c.wins === 1 ? '' : 's'} · 🎮 ${c.games} game${c.games === 1 ? '' : 's'} · 💥 ${c.captures} captures`;
  const draw = (relation) => {
    actions.replaceChildren();
    if (relation === 'friend') actions.append(h('span', { class: 'chip ok', text: '🤝 Friends' }));
    else if (relation === 'outgoing') actions.append(h('span', { class: 'chip', text: 'Friend request sent' }));
    else if (relation === 'incoming' || relation === 'none') {
      actions.append(
        h('button', {
          class: 'btn primary',
          id: 'card-add',
          text: relation === 'incoming' ? 'Accept friend request' : '➕ Add friend',
          onclick: async () => {
            const out = await ask('friend:add', { id: c.id });
            if (out.error) return toast(out.error);
            toast(out.relation === 'friend' ? `You and ${c.name} are now friends 🤝` : 'Friend request sent');
            draw(out.relation);
            reload();
          },
        })
      );
    }
  };
  draw(c.relation);
}
