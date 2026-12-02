'use strict';
/**
 * Everything players can earn, buy or send. Coins are play-money only: they are earned by
 * playing and by the daily bonus, and spent on looks. They cannot be bought, staked or cashed out.
 */
const START_COINS = 500;

const REWARDS = {
  daily: [100, 150, 200, 250, 300, 400, 500], // day 1..7 of a streak, then it starts again
  friends: { win: 100, second: 40, play: 15 },
  bots: { win: 30, play: 5 },
  capture: 5,
  maxCaptureBonus: 100,
};

const BOARDS = [
  { id: 'classic', name: 'Classic', price: 0, cell: '#fbf4e4', line: '#cdbf9c', inner: '#fffdf7', star: '#b3a37c', frame: '#2a1f12', trim: '#c9a25a' },
  { id: 'midnight', name: 'Midnight', price: 400, cell: '#252c55', line: '#434c8a', inner: '#141936', star: '#8f9bf0', frame: '#090b18', trim: '#6b74c9' },
  { id: 'teak', name: 'Teak Wood', price: 600, cell: '#ecd3a4', line: '#b98f55', inner: '#f9edd2', star: '#9a6f35', frame: '#4a2c12', trim: '#d9a441' },
  { id: 'mint', name: 'Mint', price: 800, cell: '#e6f6ee', line: '#a3d6bc', inner: '#ffffff', star: '#6fbf9b', frame: '#0e4f3a', trim: '#7fe0b4' },
  { id: 'royal', name: 'Royal', price: 1500, cell: '#f4ecff', line: '#c7b0ea', inner: '#ffffff', star: '#a583dd', frame: '#2c0f57', trim: '#f0c75e' },
];

// the look of each dice lives in frontend/css/style.css (.dice[data-theme="..."])
const DICE = [
  { id: 'classic', name: 'Classic', price: 0 },
  { id: 'gold', name: 'Gold', price: 300 },
  { id: 'ruby', name: 'Ruby', price: 500 },
  { id: 'ocean', name: 'Ocean', price: 500 },
  { id: 'neon', name: 'Neon', price: 1000 },
];

// Profile pictures: each one is a file in frontend/avatars/. To add one, put the picture there
// (svg, png, jpg or webp, square) and its file name in this list.
const AVATARS = Array.from({ length: 24 }, (_, i) => `p${String(i + 1).padStart(2, '0')}.svg`);
const BOT_AVATARS = Array.from({ length: 8 }, (_, i) => `bot${i + 1}.svg`); // computer players
const SEAT_AVATARS = ['pawn0.svg', 'pawn1.svg', 'pawn2.svg', 'pawn3.svg']; // pass & play: red, green, yellow, blue

const isAvatar = (v) => AVATARS.includes(v);
const randomAvatar = () => AVATARS[Math.floor(Math.random() * AVATARS.length)];

const STICKERS = [
  { id: 'lol', emoji: '😂', text: 'LOL!', anim: 'bounce' },
  { id: 'six', emoji: '🎲', text: 'Give me a 6!', anim: 'spin' },
  { id: 'fire', emoji: '🔥', text: 'On fire!', anim: 'pulse' },
  { id: 'gotyou', emoji: '🎯', text: 'Got you!', anim: 'pop' },
  { id: 'cry', emoji: '😭', text: 'Why me?!', anim: 'shake' },
  { id: 'boss', emoji: '👑', text: 'Boss move', anim: 'sway' },
  { id: 'sleep', emoji: '😴', text: 'Wake up!', anim: 'sway' },
  { id: 'pray', emoji: '🙏', text: 'Please, no!', anim: 'pulse' },
  { id: 'cool', emoji: '😎', text: 'Too easy', anim: 'sway' },
  { id: 'angry', emoji: '😡', text: 'Revenge!', anim: 'shake' },
  { id: 'gg', emoji: '🤝', text: 'Good game', anim: 'pop' },
  { id: 'party', emoji: '🥳', text: 'Winner!', anim: 'bounce' },
];

// Tulu stickers — written in English letters, the way Tulu is usually typed in chats.
// `en` is the meaning (shown to screen readers and handy when editing this list).
// To fix a spelling or add a phrase, edit a line here and restart the server.
const TULU_STICKERS = [
  // greetings
  { id: 'tulu-namaskara', emoji: '🙏', text: 'Namaskara!', en: 'Hello!', anim: 'pulse' },
  { id: 'tulu-encha', emoji: '👋', text: 'Encha ullar?', en: 'How are you?', anim: 'sway' },
  { id: 'tulu-ushar', emoji: '😊', text: 'Ushar ulle', en: 'I am fine', anim: 'bounce' },
  { id: 'tulu-vanas', emoji: '🍛', text: 'Vanas aanda?', en: 'Had your meal?', anim: 'pop' },
  { id: 'tulu-solmelu', emoji: '🙏', text: 'Solmelu', en: 'Thank you', anim: 'pulse' },
  { id: 'tulu-bale', emoji: '🤗', text: 'Bale bale!', en: 'Come, come!', anim: 'bounce' },
  { id: 'tulu-barpe', emoji: '🏃', text: 'Yaan barpe', en: 'I am coming', anim: 'shake' },
  { id: 'tulu-thikkuga', emoji: '🤝', text: 'Nana thikkuga', en: "Let's meet again", anim: 'sway' },
  // the game
  { id: 'tulu-gobbuga', emoji: '🎮', text: 'Gobbuga!', en: "Let's play!", anim: 'bounce' },
  { id: 'tulu-aaji', emoji: '🎲', text: 'Aaji barad!', en: 'Let a six come!', anim: 'spin' },
  { id: 'tulu-onji', emoji: '😭', text: 'Onji matra?!', en: 'Only a one?!', anim: 'shake' },
  { id: 'tulu-bega', emoji: '⏳', text: 'Bega bega!', en: 'Quick, quick!', anim: 'shake' },
  { id: 'tulu-nimisha', emoji: '☝️', text: 'Onji nimisha', en: 'One minute', anim: 'sway' },
  { id: 'tulu-thoole', emoji: '👀', text: 'Thoole thoole!', en: 'Look, look!', anim: 'pop' },
  { id: 'tulu-illadeg', emoji: '🏠', text: 'Illadeg pola!', en: 'Go home!', anim: 'pop' },
  { id: 'tulu-kambala', emoji: '🐃', text: 'Kambala speed!', en: 'Fast as a Kambala race!', anim: 'shake' },
  { id: 'tulu-yedde-aavad', emoji: '🤞', text: 'Yedde aavad', en: 'All the best', anim: 'pulse' },
  { id: 'tulu-nana-gobbu', emoji: '🔁', text: 'Nana onji gobbu!', en: 'One more game!', anim: 'spin' },
  // reactions
  { id: 'tulu-daane', emoji: '🤨', text: 'Daane marre?!', en: 'What, man?!', anim: 'sway' },
  { id: 'tulu-daye', emoji: '🤔', text: 'Daye?', en: 'Why?', anim: 'sway' },
  { id: 'tulu-avasthe', emoji: '🤦', text: 'Enchina avasthe!', en: 'What a mess!', anim: 'shake' },
  { id: 'tulu-nikk', emoji: '😂', text: 'Nikk daane aand?', en: 'What happened to you?', anim: 'bounce' },
  { id: 'tulu-ayyo', emoji: '😱', text: 'Ayyo devere!', en: 'Oh God!', anim: 'shake' },
  { id: 'tulu-aavu', emoji: '👍', text: 'Aavu aavu', en: 'OK, OK', anim: 'pop' },
  { id: 'tulu-ijji', emoji: '🙅', text: 'Ijji ijji!', en: 'No, no!', anim: 'shake' },
  { id: 'tulu-bodchi', emoji: '✋', text: 'Bodchi!', en: "Don't want it!", anim: 'pop' },
  { id: 'tulu-gottuji', emoji: '🤷', text: 'Gottuji', en: "I don't know", anim: 'sway' },
  { id: 'tulu-kusal', emoji: '😤', text: 'Kusal attu!', en: 'This is no joke!', anim: 'pulse' },
  { id: 'tulu-pokkade', emoji: '😏', text: 'Pokkade!', en: 'Just like that!', anim: 'sway' },
  { id: 'tulu-daala', emoji: '😌', text: 'Daala ijji', en: "It's nothing", anim: 'sway' },
  { id: 'tulu-bvc', emoji: '🤬', text: 'BVC!', en: 'You rascal! (friendly teasing)', anim: 'shake' },
  { id: 'tulu-savuya', emoji: '💀', text: 'Enchi savuya!', en: 'What the hell is this!', anim: 'shake' },
  // good vibes
  { id: 'tulu-mast', emoji: '😄', text: 'Mast kushi!', en: 'So happy!', anim: 'bounce' },
  { id: 'tulu-porlu', emoji: '😍', text: 'Porlu undu!', en: 'Beautiful!', anim: 'pulse' },
  { id: 'tulu-yedde', emoji: '👏', text: 'Yedde aand!', en: 'That went well!', anim: 'pop' },
  { id: 'tulu-shabash', emoji: '💪', text: 'Shabash maraya!', en: 'Well done, man!', anim: 'pulse' },
  { id: 'tulu-gammath', emoji: '🥳', text: 'Gammath!', en: 'What fun!', anim: 'bounce' },
  { id: 'tulu-bejar', emoji: '🥺', text: 'Bejar malpodchi', en: "Don't be sad", anim: 'sway' },
  { id: 'tulu-chaa', emoji: '☕', text: 'Chaa parka?', en: 'Shall we have tea?', anim: 'sway' },
  { id: 'tulu-kori', emoji: '🍗', text: 'Kori rotti party!', en: 'Chicken curry and rotti party!', anim: 'bounce' },
  // Tulunad pride
  { id: 'tulu-pili', emoji: '🐯', text: 'Pili nalike!', en: 'Tiger dance!', anim: 'shake' },
  { id: 'tulu-kudla', emoji: '❤️', text: 'Namma Kudla', en: 'Our Mangalore', anim: 'pulse' },
  { id: 'tulu-jai', emoji: '🚩', text: 'Jai Tulunad!', en: 'Victory to Tulunad!', anim: 'sway' },
].map((s) => ({ ...s, pack: 'tulu' }));

STICKERS.push(...TULU_STICKERS);

// things you can throw at one particular player
// (only emoji that older Android phones can also draw)
const THROWS = ['🍅', '🥚', '🥿', '💧', '🌹', '❤️', '💋', '🎂'];
// emoji you can send to one particular player: it flies from your seat to theirs, for all to see
const AIMS = ['😂', '😍', '😎', '😭', '😡', '👏', '🔥', '🙏', '👍', '💔', '🎉', '😜', '🤣', '😱', '🥳', '😈'];

function item(key) {
  const [type, id] = String(key == null ? '' : key).split(':');
  const list = type === 'board' ? BOARDS : type === 'dice' ? DICE : null;
  const found = list && list.find((x) => x.id === id);
  return found ? { ...found, type, key: `${type}:${id}` } : null;
}

const publicCatalog = { boards: BOARDS, dice: DICE, stickers: STICKERS, throws: THROWS, aims: AIMS, rewards: REWARDS, avatars: AVATARS };

module.exports = { START_COINS, REWARDS, BOARDS, DICE, STICKERS, THROWS, AIMS, AVATARS, BOT_AVATARS, SEAT_AVATARS, isAvatar, randomAvatar, item, publicCatalog };
