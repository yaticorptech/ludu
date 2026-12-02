# Ludo Katte

Online Ludo for phones — play with friends in a private room, chat for free
(text, emoji, stickers, voice messages, live voice talk), earn coins, collect
themes and climb the ranking. Works in the browser, nothing to install.

*(“Katte” is the Kannada word for the spot where friends sit and chat. The name
lives in `frontend/index.html`, `frontend/manifest.webmanifest` and `APP_NAME` in
`frontend/js/state.js` if you want to change it.)*

The project is two parts that are deployed separately:

| Folder | What it is | Where it goes |
|---|---|---|
| `frontend/` | The website: plain HTML, CSS and JavaScript | **Vercel** |
| `backend/` | The game server: Node.js, Socket.IO, SQLite | **Railway** |

## Run it

On your own computer one command runs both parts — the game server also serves the website:

```bash
cd backend
npm install
npm run demo       # http://localhost:8190 — phone login shows its code on screen (for trying out)
npm run dev        # the same, and restarts when you change the server code
npm start          # the game server only, the way Railway runs it (no website, phone login off unless SMS is set up)
npm test           # 71 tests: rules, full simulated games, rooms, chat, accounts, avatars, friends, live talk, cross-site rules
```

Needs Node 22.13 or newer (it uses Node's built-in SQLite — no database to install).

## Put it online: Vercel + Railway

Put the whole project (both folders) in one GitHub repository, then:

**1. Game server on Railway**

1. New Project → Deploy from GitHub repo → choose the repository.
2. Service → Settings → **Root Directory**: `backend`. Railway builds it from `backend/Dockerfile`.
3. Add a **Volume** to the service, mount path `/data`. The database is kept there.
   **Without a volume every deploy wipes all accounts, coins and friends** (the server log warns you).
4. Settings → Networking → **Generate Domain**. If it asks for a port, use the one in the deploy
   log (“running on port …”). This address is your server address.
5. Open `https://<your-server-address>/health` — it should show `{"ok":true,…}`.

**2. Website on Vercel**

1. Add New → Project → import the same repository.
2. **Root Directory**: `frontend`. Leave the framework as “Other”; `frontend/vercel.json` sets the rest.
3. Environment Variables → `BACKEND_URL` = your server address, e.g. `https://ludo-katte.up.railway.app`.
4. Deploy and open the site. The home screen should say **Online** at the bottom.
   (“Connecting…” that never changes means the website cannot reach the server — check `BACKEND_URL`
   and `FRONTEND_ORIGIN`. After changing `BACKEND_URL`, redeploy on Vercel.)

**3. Let only your website use the server** (recommended)

On Railway add the variable `FRONTEND_ORIGIN` = your website address, e.g.
`https://ludo-katte.vercel.app`. Several addresses go in one line, separated by commas, and `*`
stands for any text — `https://ludo-katte-*.vercel.app` covers Vercel's preview links.
This stops other websites from using your server; it is not a password.

## What is in the game

| | |
|---|---|
| **Play with Friends** | Create a room, share the 4-letter code or the WhatsApp link, or invite a friend with one tap. 2–8 players: the table grows to six and then eight seats as friends join (the host can also set it), and five or more play on a six- or eight-armed board. Empty seats can be filled with computer players. |
| **Download app** | The home screen has a “Download app” button: the game installs on the phone's home screen straight from the browser (it is a web app, a PWA — no app store). On iPhones the button shows the Safari steps instead. |
| **Team 2 v 2** | Red + Yellow vs Green + Blue. Partners cannot capture each other. When your four tokens are home your rolls move your partner’s tokens. |
| **Vs Computer / Pass & Play** | Practice alone, or 2–4 people on one phone. |
| **Text chat, emoji, stickers** | Free. Stickers are big animated emoji with a caption; they pop up next to the sender on the board. Two packs: 12 general stickers and 43 **Tulu** stickers (their own “ತುಳು Tulu” tab), written in English letters. Spellings and meanings are in `TULU_STICKERS` in `backend/server/catalog.js`. |
| **Message one player** | In the chat, the “To” row sends to everyone, to your team, or to one particular player: text, emoji, stickers and voice that only that player sees (marked 🔒). Tapping a player also offers “Message … only”. |
| **Send to a player** | Tap a player — a friend or a computer player — and pick an emoji, a sticker, or something to throw (tomato, egg, slipper, rose…): it flies across the table to them for everyone to see. Works against the computer too. |
| **Voice messages** | Tap 🎤, speak (up to 30 s), Send. Auto-plays for the others, stays in the chat to replay. |
| **Live voice talk** | Tap 📞 to open your microphone to everyone on the call; 🎙️ mutes. A green ring shows who is speaking. |
| **Avatars** | 24 profile pictures to choose from on the home screen. Computer players are robots; pass & play seats show a token in their colour. |
| **Accounts** | Every phone gets an account automatically. Log in with a phone number (or Google) to keep it and get it back on another phone. |
| **Stats and ranking** | Wins, games and captures are saved. Ranking among your friends, and a top-50 of everyone. Only games with at least two real people are ranked. |
| **Friends** | Add by 6-letter friend code or by tapping a player in a game. See who is online and invite them with one tap. |
| **Look and sound** | Glossy board with raised tiles, jewel-style tokens that hop square by square, a 3D dice that rolls on the spot beside the player on turn, sparks and a board shake on a capture, a star burst on reaching home, a glow on the yard of the player on turn, and markers showing where each movable token would land. All sound effects are original and generated in the browser. |
| **Coins** | Play-money. 500 to start, a daily bonus that grows over 7 days, and coins for every game (more for winning and capturing). |
| **Shop** | Spend coins on board themes (only you see yours) and dice (everyone sees your dice). |

Coins cannot be bought with money, staked on a game, or cashed out — on purpose.

## Settings (environment variables)

Website (Vercel):

| Variable | What it does |
|---|---|
| `BACKEND_URL` | Address of the game server. Needed for every build; written into the site by `frontend/build.js`. |

Game server (Railway):

| Variable | What it does |
|---|---|
| `PORT` | Port to listen on (default 8190). Railway sets it for you. |
| `FRONTEND_ORIGIN` | Website address(es) allowed to use this server. Not set = any website. |
| `MONGO_URI` | Address of a MongoDB database (for example MongoDB Atlas). When set, accounts, coins, stats and friends are kept there instead of in the database file. The first start copies the accounts from the file over. Keep it only in Railway's variables — never in the code. |
| `LUDO_DB` | Where the database file lives. Default: `ludo.db` on the Railway volume if one is attached, otherwise `backend/data/ludo.db`. |
| `SERVE_FRONTEND` | Folder of the website to serve from the game server too. `npm run dev` and `npm run demo` set it to `../frontend`; leave it unset on Railway. |
| `TURN_SECONDS` | Turn clock in friends games (default 30) |
| `REQUIRE_LOGIN=1` | Nobody plays before logging in: the site opens on a welcome screen that asks for a name and a login. The live server uses it. Ignored when no login is switched on. |
| `OTP_MODE=number` | Phone login with the number alone: type a mobile number and you are in, no code. This is what the live server uses. See “Good to know”. |
| `OTP_MODE=demo` | Phone login shows the code on screen instead of sending an SMS. **Only for your own computer.** |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` | Real SMS login codes through Twilio (leave `OTP_MODE` unset to use them) |
| `GOOGLE_CLIENT_ID` | Switches on “Continue with Google” (a free OAuth client ID from Google Cloud; add your website's Vercel address as an authorised JavaScript origin) |
| `TURN_URL`, `TURN_USERNAME`, `TURN_PASSWORD` | Optional relay for live talk on networks that block direct calls |

## Good to know

- **Microphone features need HTTPS.** Browsers only open the microphone on
  `https://` sites or on `localhost`. Voice messages fall back to the phone’s
  own recorder on plain `http://`; live talk simply needs HTTPS. Vercel and
  Railway both give you HTTPS addresses, so both work on phones.
- **Live talk is phone-to-phone.** The sound does not pass through this server,
  so it costs nothing. On the same Wi-Fi and on most home connections it just
  works. Some mobile-data networks block direct connections; for those you need
  a TURN relay (see the settings above).
- **Login by number alone does not check whose number it is.** With
  `OTP_MODE=number` there is no code: whoever types a mobile number gets the
  account saved to it — its coins, stats and friends, and its seat if that
  player is in a game. It is the simplest login and costs nothing; switch to SMS
  codes (the Twilio settings) when that stops being acceptable. `OTP_MODE=demo`
  has the same weakness and is only for trying things on your own computer.
- **Twilio SMS and Google login are wired up but have not been tried with real
  credentials yet** — test them once you add yours.
- **What is saved:** accounts, coins, stats, themes and friends, in
  `backend/data/ludo.db` (on Railway: `ludo.db` on the volume). Back that file
  up. **What is not saved:** rooms, chat and voice clips — they live in memory
  and are gone when the room closes or the server restarts. Every Railway
  deploy restarts the server, so it ends the games being played at that moment.
- **One server process.** Keep the Railway service at one replica, and do not
  let it sleep when idle. For more than one instance you would need Socket.IO’s
  Redis adapter and shared room state.
- Voice notes are recorded as WebM/Opus (Chrome, Android) or MP4 (Safari).
  iPhones need iOS 17.4+ to play notes recorded on Android.

## Code map

```
backend/                      → Railway
  server/engine.js    Ludo rules — pure functions, no networking
  server/bot.js       Computer player
  server/rooms.js     Rooms, seats, turn clock, chat, voice clips, live-talk signalling, rewards
  server/accounts.js  SQLite: accounts, login, coins, daily bonus, shop, stats, friends, ranking
  server/mongo.js     MongoDB as the permanent record (MONGO_URI): loads on start, saves every change
  server/social.js    Socket events for account, shop, friends, invites
  server/catalog.js   Rewards, board and dice themes, stickers, throwables, avatars (edit here to add more)
  server/index.js     Express + Socket.IO wiring, settings, which websites may connect
  test/               node --test
  Dockerfile          How Railway builds and starts the server
  data/               The database on your own computer (not uploaded)

frontend/                     → Vercel
  index.html          The one page
  config.js           Address of the game server (empty = same address; Vercel's build fills it in)
  build.js            Vercel build: copies the site to dist/ and writes BACKEND_URL into config.js
  vercel.json         Vercel settings
  vendor/             Socket.IO browser library (same version as the server's)
  avatars/            Profile pictures (people), robots for computer players, tokens for pass & play
  js/app.js           Screens: home, lobby, game table
  js/board.js         Board drawing, themes, token animation and effects
  js/geometry.js      Where every square, yard and seat is on a board with 4, 6 or 8 arms
  js/install.js       The “Download app” button
  sw.js, icons/       What makes the site installable as an app
  js/dice.js          The 3D dice and its throw
  js/sound.js         Sound effects (generated in the browser, no audio files)
  css/game.css        Styling of the game table
  js/chat.js          Chat, stickers, throwing, voice recording and playback
  js/talk.js          Live voice talk (WebRTC)
  js/account.js, friends.js, shop.js   The matching screens
```

The website and the game server talk over Socket.IO only, plus one plain link for
playing back voice messages (`/v/…` on the game server).

The server decides every dice roll, move, reward and purchase; phones only send
requests like “roll” or “buy this”, so nobody can cheat by editing the page.

To add a sticker, theme or throwable, add a line to `backend/server/catalog.js` (dice
themes also need their colours in `frontend/css/style.css`).

To add an avatar, put a square picture (svg, png, jpg or webp) in `frontend/avatars/` and its
file name in `AVATARS` in `backend/server/catalog.js`. Both parts have to be deployed for it to
show up: Vercel for the picture, Railway for the list.
