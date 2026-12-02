// My account: coins, daily bonus, stats, saving the account with a login, and the ranking.
import { $, S, h, toast, ask, fmtCoins, coinIcon, avatar, APP_NAME } from './state.js';
import { modal, closeModal, modalOpen, copyText } from './ui.js';
import { sfx } from './sound.js';

const MEDALS = ['🥇', '🥈', '🥉'];
let dailyOffered = false;
let lastCoins = null;

const isSaved = () => !!(S.acct && (S.acct.linked.phone || S.acct.linked.google));

/** Repaint everything on the home screen that shows account data. */
export function refresh() {
  const a = S.acct;
  if (!a) return;
  const pill = $('#coins');
  pill.textContent = fmtCoins(a.coins);
  if (lastCoins != null && a.coins !== lastCoins) {
    const btn = $('#coins-btn');
    btn.classList.remove('bump');
    void btn.offsetWidth;
    btn.classList.add('bump');
  }
  lastCoins = a.coins;
  $('#daily-btn').hidden = !a.daily.available;
  $('#pstats').textContent = `🏆 ${a.stats.wins} win${a.stats.wins === 1 ? '' : 's'} · 🎮 ${a.stats.games} game${a.stats.games === 1 ? '' : 's'}`;
  $('#acct-btn').textContent = isSaved() ? 'My account ✓' : 'Save my account';
  if (modalOpen('account')) openAccount();
}

/* --------------------------------------------------------- daily bonus */

export function openDaily() {
  const d = S.acct && S.acct.daily;
  if (!d) return;
  if (!d.available) return toast('Already collected today — come back tomorrow 🎁');
  const strip = h(
    'div',
    { class: 'days' },
    d.amounts.map((amt, i) =>
      h('div', { class: `day${i + 1 < d.day ? ' done' : i + 1 === d.day ? ' now' : ''}` }, h('small', { text: `Day ${i + 1}` }), h('b', null, i + 1 < d.day ? '✓' : coinIcon()), h('span', { text: amt }))
    )
  );
  const btn = h('button', { class: 'btn primary big', text: `Collect ${d.amount} coins` });
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    const res = await ask('acct:daily');
    closeModal('daily');
    if (res.error) return toast(res.error);
    sfx.coin();
    toast(`+${res.amount} coins! See you tomorrow for more`, 2800);
  });
  modal('Daily bonus 🎁', h('div', { class: 'opts' }, h('p', { class: 'hint', text: 'Free coins every day. Come back 7 days in a row and the bonus keeps growing.' }), strip, btn), { id: 'daily' });
}

/** Offer the bonus once per visit, when the player is on the home screen with nothing else open. */
export function maybeOfferDaily() {
  if (dailyOffered || !S.acct || !S.acct.daily.available || S.room || modalOpen()) return;
  if (new URLSearchParams(location.search).get('room')) return;
  dailyOffered = true;
  openDaily();
}

/* --------------------------------------------------------------- login */

function loggedIn(res) {
  closeModal();
  if (res.switched) {
    toast('Welcome back! Loading your saved account…', 2500);
    setTimeout(() => location.reload(), 1100);
  } else {
    toast('Account saved ✅ You can now log in on any phone', 3200);
  }
}

/** The code step. `after` gets the result; with `back` (the welcome screen) it cannot simply be closed. */
function phoneCode(phone, sent, after = loggedIn, back) {
  const input = h('input', { class: 'code-in', inputmode: 'numeric', maxlength: 6, placeholder: '••••••', autocomplete: 'one-time-code', 'aria-label': 'Login code' });
  const go = async () => {
    if (input.value.trim().length < 6) return toast('Enter the 6-digit code');
    const res = await ask('acct:otp:verify', { phone, code: input.value });
    if (res.error) return toast(res.error);
    after(res);
  };
  input.addEventListener('input', () => (input.value = input.value.replace(/\D/g, '')));
  input.addEventListener('keydown', (e) => e.key === 'Enter' && go());
  modal(
    'Enter the code',
    h(
      'div',
      { class: 'opts' },
      h('p', { class: 'hint', text: `We sent a 6-digit code to ${sent.phone}.` }),
      sent.demoCode && h('p', { class: 'demo', id: 'demo-code', 'data-code': sent.demoCode, text: `Demo mode — SMS is not set up yet, so here is your code: ${sent.demoCode}` }),
      input,
      h('button', { class: 'btn primary big', text: 'Confirm', onclick: go }),
      back && h('button', { class: 'link', text: '← Change the number', onclick: back })
    ),
    { id: 'login', closable: !back }
  );
  input.focus();
}

function phoneLogin() {
  const noCode = S.auth.phone === 'number'; // this server logs in with the number alone
  const input = h('input', { class: 'code-in phone', type: 'tel', inputmode: 'tel', maxlength: 16, placeholder: '98765 43210', autocomplete: 'tel-national', 'aria-label': 'Mobile number' });
  let busy = false;
  const go = async () => {
    if (busy) return;
    busy = true;
    const res = await ask(noCode ? 'acct:phone' : 'acct:otp:request', { phone: input.value });
    busy = false;
    if (res.error) return toast(res.error);
    if (noCode) loggedIn(res);
    else phoneCode(input.value, res);
  };
  input.addEventListener('keydown', (e) => e.key === 'Enter' && go());
  const hint = noCode
    ? 'Type your 10-digit mobile number. Use the same number on any phone to get this account back.'
    : 'Type your 10-digit mobile number. We send a code to check it is yours.';
  modal('Log in with your phone', h('div', { class: 'opts' }, h('p', { class: 'hint', text: hint }), input, h('button', { class: 'btn primary big', id: 'login-go', text: noCode ? 'Log in' : 'Send code', onclick: go })), { id: 'login' });
  input.focus();
}

/* ------------------------------------------------------ welcome screen */

// names the game hands out by itself — not a name the player chose
const noName = (n) => !n || n === 'Player' || /^Guest\d{4}$/.test(n);
const tidyName = (v) => String(v || '').replace(/\s+/g, ' ').trim();
let gateDone = null;

/**
 * On a server that asks for a login, nobody plays before logging in and giving a name: this
 * screen stays up until both are done, then `done` runs (straight away when nothing is missing).
 */
export function gate(done) {
  if (done) gateDone = done;
  const required = !!(S.auth && S.auth.required && S.acct);
  const needLogin = required && !isSaved();
  const needName = required && noName(S.acct.name);
  if (!needLogin && !needName) {
    closeModal('gate');
    const run = gateDone;
    gateDone = null;
    return run && run();
  }
  if (modalOpen('gate')) return; // reconnected while the form is open: keep what was typed

  const phoneMode = needLogin ? S.auth.phone : 'off';
  const again = () => {
    closeModal();
    gate();
  };
  const after = (res) => {
    if (!res.switched) return again(); // logged in: through, unless the name is still missing
    closeModal();
    toast('Welcome back! Loading your saved account…', 2500);
    setTimeout(() => location.reload(), 1100);
  };

  const name = h('input', { class: 'code-in phone', id: 'gate-name', maxlength: 16, placeholder: 'Your name', autocomplete: 'nickname', enterkeyhint: 'next', 'aria-label': 'Your name', value: noName(S.acct.name) ? '' : S.acct.name });
  const phone = phoneMode !== 'off' && h('input', { class: 'code-in phone', id: 'gate-phone', type: 'tel', inputmode: 'tel', maxlength: 16, placeholder: '98765 43210', autocomplete: 'tel-national', 'aria-label': 'Mobile number' });
  const goodName = () => [...tidyName(name.value)].length >= 2 && !noName(tidyName(name.value));
  const saveName = async () => {
    if (!goodName()) {
      toast('Enter your name');
      name.focus();
      return false;
    }
    const res = await ask('profile', { name: tidyName(name.value) });
    if (res.error) toast(res.error);
    return !res.error;
  };

  let busy = false;
  const go = async () => {
    if (busy) return;
    busy = true;
    try {
      if (!(await saveName())) return;
      if (!phone) return needLogin ? toast('Use the Google button to log in') : again();
      if (phoneMode === 'number') {
        const res = await ask('acct:phone', { phone: phone.value });
        return res.error ? toast(res.error) : after(res);
      }
      const sent = await ask('acct:otp:request', { phone: phone.value });
      if (sent.error) return toast(sent.error);
      phoneCode(phone.value, sent, after, again);
    } finally {
      busy = false;
    }
  };
  name.addEventListener('keydown', (e) => e.key === 'Enter' && (phone ? phone.focus() : go()));
  if (phone) phone.addEventListener('keydown', (e) => e.key === 'Enter' && go());

  const google =
    needLogin &&
    S.auth.google &&
    googleButton(async (res) => {
      if (!res.switched && goodName()) await ask('profile', { name: tidyName(name.value) });
      after(res);
    });
  modal(
    `Welcome to ${APP_NAME}`,
    h(
      'div',
      { class: 'opts gate' },
      h('p', { class: 'hint', text: !needLogin ? 'Enter your name to start playing.' : phone ? 'Enter your name and mobile number to start playing.' : 'Enter your name and log in to start playing.' }),
      h('label', null, h('span', { text: 'Your name' }), name),
      phone && h('label', null, h('span', { text: 'Mobile number' }), phone),
      (phone || !needLogin) && h('button', { class: 'btn primary big', id: 'gate-go', text: phoneMode === 'sms' || phoneMode === 'demo' ? 'Send code' : 'Start playing', onclick: go }),
      google,
      phone && h('p', { class: 'hint', text: 'Use the same number on any phone to get your coins, stats and friends back.' })
    ),
    { id: 'gate', closable: false }
  );
  (name.value ? phone || name : name).focus();
}

function googleButton(after = loggedIn) {
  const box = h('div', { class: 'google-box' });
  const start = () => {
    window.google.accounts.id.initialize({
      client_id: S.auth.google,
      callback: async (reply) => {
        const res = await ask('acct:google', { credential: reply.credential });
        if (res.error) return toast(res.error);
        after(res);
      },
    });
    window.google.accounts.id.renderButton(box, { theme: 'filled_blue', size: 'large', shape: 'pill', text: 'continue_with', width: 280 });
  };
  if (window.google && window.google.accounts) start();
  else {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = start;
    s.onerror = () => (box.textContent = 'Google login could not load — check your connection.');
    document.head.append(s);
  }
  return box;
}

export function openAccount() {
  const a = S.acct;
  if (!a) return;
  const st = a.stats;
  const stat = (label, value) => h('div', { class: 'stat' }, h('b', { text: value }), h('small', { text: label }));
  const phoneOn = S.auth && S.auth.phone && S.auth.phone !== 'off';
  const googleOn = S.auth && S.auth.google;

  let save;
  if (isSaved()) {
    save = h(
      'div',
      { class: 'save-box ok' },
      h('p', { text: `✅ Saved${a.linked.phone ? ` to ${a.linked.phone}` : ''}${a.linked.google ? ` · Google${a.linked.google === true ? '' : ` (${a.linked.google})`}` : ''}` }),
      h('p', { class: 'hint', text: 'Log in the same way on a new phone to get your coins, stats and friends back.' }),
      h('button', {
        class: 'btn ghost',
        text: 'Log out on this phone',
        onclick: async () => {
          if (!window.confirm('Log out? Your account stays saved — log in again any time to get it back.')) return;
          const res = await ask('acct:logout');
          if (res.error) return toast(res.error);
          location.reload();
        },
      })
    );
  } else {
    save = h(
      'div',
      { class: 'save-box' },
      h('p', { text: 'Your coins and stats are only on this phone.' }),
      h('p', { class: 'hint', text: 'Log in once to keep them safe and use them on any phone.' }),
      phoneOn && h('button', { class: 'btn primary big', id: 'login-phone', text: '📱 Log in with phone number', onclick: phoneLogin }),
      googleOn && googleButton(),
      !phoneOn && !googleOn && h('p', { class: 'hint', text: 'Login is not switched on for this server yet.' })
    );
  }

  modal(
    'My account',
    h(
      'div',
      { class: 'opts' },
      h(
        'div',
        { class: 'acct-head' },
        avatar(a.avatar, 'big'),
        h(
          'div',
          null,
          h('strong', { text: a.name }),
          h('div', { class: 'code-row' }, 'Friend code ', h('b', { text: a.code }), h('button', { class: 'mini alt', text: 'Copy', onclick: () => copyText(a.code, () => toast('Friend code copied')) }))
        )
      ),
      h('div', { class: 'stat-grid' }, stat('Wins', st.wins), stat('Games', st.games), stat('Win rate', st.games ? `${Math.round((st.wins / st.games) * 100)}%` : '–'), stat('Captures', st.captures)),
      h('p', { class: 'hint', text: `Against the computer: ${st.botWins} win${st.botWins === 1 ? '' : 's'} in ${st.botGames} game${st.botGames === 1 ? '' : 's'} (these are not ranked).` }),
      save
    ),
    { id: 'account' }
  );
}

/* --------------------------------------------------------- leaderboard */

export function openLeaderboard(openFriends) {
  const list = h('div', { class: 'lb', id: 'lb-list' });
  const tabs = [
    ['friends', 'Friends'],
    ['all', 'Everyone'],
  ].map(([scope, label]) => h('button', { 'data-scope': scope, text: label, onclick: () => load(scope) }));

  async function load(scope) {
    tabs.forEach((t) => t.classList.toggle('on', t.dataset.scope === scope));
    list.replaceChildren(h('p', { class: 'hint', text: 'Loading…' }));
    const res = await ask('lb:get', { scope });
    if (res.error) return list.replaceChildren(h('p', { class: 'hint', text: res.error }));
    const rows = res.rows.map((r) =>
      h(
        'div',
        { class: `lb-row${r.me ? ' me' : ''}` },
        h('b', { class: 'rk', text: r.rank ? MEDALS[r.rank - 1] || r.rank : '–' }),
        avatar(r.avatar, 'sm'),
        h('span', { class: 'nm', text: r.name + (r.me ? ' (you)' : '') }),
        h('span', { class: 'pts' }, h('b', { text: r.wins }), h('small', { text: ` win${r.wins === 1 ? '' : 's'} · ${r.games} played` }))
      )
    );
    list.replaceChildren(...rows);
    if (scope === 'friends' && res.rows.length <= 1) {
      list.append(
        h('p', { class: 'hint', text: 'Add friends to see how you compare with them.' }),
        h('button', { class: 'btn ghost', text: '👫 Find friends', onclick: openFriends })
      );
    }
    if (scope === 'all' && !res.rows.some((r) => r.rank)) list.append(h('p', { class: 'hint', text: 'Nobody has finished a ranked game yet. Be the first!' }));
  }

  modal(
    'Ranking 🏆',
    h('div', { class: 'opts' }, h('div', { class: 'seg' }, tabs), list, h('p', { class: 'hint', text: 'Ranked by wins in games with friends. Games against the computer do not count.' })),
    { id: 'lb' }
  );
  load('friends');
}
