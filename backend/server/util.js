'use strict';

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

function cleanName(v) {
  const s = String(v == null ? '' : v)
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return [...s].slice(0, 16).join('') || 'Player';
}

function cleanAvatar(v) {
  const s = String(v == null ? '' : v).trim();
  return s && s.length <= 16 && [...s].length <= 4 ? s : '😀';
}

/**
 * socket.on with a reply: the handler returns a result (or a promise of one) and it is sent
 * back as the acknowledgement. Errors never crash the server or leak details to the client.
 */
function handler(socket) {
  return (event, fn) =>
    socket.on(event, (payload, ack) => {
      if (typeof payload === 'function') {
        ack = payload;
        payload = {};
      }
      const reply = (res) => typeof ack === 'function' && ack(res || { ok: true });
      const fail = (err) => {
        console.error(`[${event}]`, err);
        reply({ error: 'Something went wrong' });
      };
      try {
        const out = fn(payload && typeof payload === 'object' ? payload : {});
        if (out && typeof out.then === 'function') out.then(reply, fail);
        else reply(out);
      } catch (err) {
        fail(err);
      }
    });
}

/**
 * Which websites may use this server from a browser. `list` is what FRONTEND_ORIGIN holds:
 * addresses separated by commas, where `*` stands for any text — for example
 * "https://ludo.vercel.app, https://ludo-*.vercel.app". A missing "https://", a trailing slash
 * or a path are forgiven. Returns a test for an Origin header, or null when any website may.
 */
function originCheck(list) {
  const items = (Array.isArray(list) ? list : String(list || '').split(','))
    .map((s) => /^\s*([a-z][a-z0-9+.-]*:\/\/)?([^/\s]*)/i.exec(String(s)))
    .filter((m) => m[2])
    .map((m) => (m[1] || 'https://') + m[2]);
  if (!items.length || items.some((s) => /^https:\/\/\*$/.test(s))) return null;
  const tests = items.map(
    (s) =>
      new RegExp(
        `^${s
          .split('*')
          .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
          .join('[^/]*')}$`,
        'i'
      )
  );
  return (origin) => typeof origin === 'string' && tests.some((re) => re.test(origin));
}

module.exports = { clamp, cleanName, cleanAvatar, handler, originCheck };
