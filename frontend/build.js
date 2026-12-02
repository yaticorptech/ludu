'use strict';
// Builds the website for Vercel: copies the site into dist/ and writes the game server's address
// (the BACKEND_URL setting) into dist/config.js.   Usage: BACKEND_URL=https://… node build.js
const fs = require('fs');
const path = require('path');

const SITE = ['index.html', 'icon.svg', 'manifest.webmanifest', 'sw.js', 'css', 'js', 'vendor', 'avatars', 'icons'];
const out = path.join(__dirname, 'dist');

function fail(msg) {
  console.error(`\n  ✖ ${msg}\n`);
  process.exit(1);
}

const raw = (process.env.BACKEND_URL || '').trim();
if (!raw) {
  fail(
    'BACKEND_URL is not set.\n' +
      '    In Vercel: Project → Settings → Environment Variables → add BACKEND_URL with the address\n' +
      '    of your Railway server (for example https://ludo-katte.up.railway.app), then redeploy.'
  );
}
let server;
try {
  server = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
} catch {
  fail(`BACKEND_URL is not a web address: "${raw}"`);
}
if (!/^https?:$/.test(server.protocol)) fail(`BACKEND_URL must start with https:// — got "${raw}"`);
if (server.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(server.hostname)) {
  console.warn('  ⚠ BACKEND_URL is http:// — a website on https:// cannot connect to it. Use the https:// address.');
}

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out);
for (const name of SITE) fs.cpSync(path.join(__dirname, name), path.join(out, name), { recursive: true });
fs.writeFileSync(path.join(out, 'config.js'), `window.LUDO_SERVER = ${JSON.stringify(server.origin)};\n`);

console.log(`  Website built in dist/ — game server: ${server.origin}`);
