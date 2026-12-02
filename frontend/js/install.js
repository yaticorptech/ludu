// "Download app": puts the game on the phone's home screen. It is a web app, so it installs
// straight from the browser — no app store — and opens full-screen like any other app.
import { $, h, toast, APP_NAME } from './state.js';
import { modal } from './ui.js';

let offer = null; // the browser's own install dialog, when it has one ready for us

const installed = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const onIphone = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** Browsers without an install dialog (iPhone, some others): show where the option is. */
function howTo() {
  const steps = onIphone()
    ? ['Tap the Share button  ⬆️  at the bottom of Safari.', 'Scroll down and tap “Add to Home Screen”.', 'Tap “Add”. The game is now on your home screen.']
    : /android/i.test(navigator.userAgent)
      ? ['Tap the  ⋮  menu at the top of the browser.', 'Tap “Install app” or “Add to Home screen”.', 'Tap “Install”. The game is now with your other apps.']
      : ['Click the install icon at the right end of the address bar (or open the browser menu).', `Choose “Install ${APP_NAME}”.`, 'It opens in its own window, like an app.'];
  modal(
    'Download the app',
    h(
      'div',
      { class: 'opts' },
      h('p', { class: 'hint', text: `${APP_NAME} installs straight from your browser — free, no app store needed.` }),
      h('div', { class: 'rules' }, steps.map((t, i) => h('p', null, h('b', { text: `${i + 1}.` }), h('span', { text: t })))),
      onIphone() && !/safari/i.test(navigator.userAgent.replace(/crios|fxios|edgios/gi, '')) && h('p', { class: 'hint', text: 'On an iPhone this works in Safari: open this page there first.' })
    ),
    { id: 'install' }
  );
}

async function install() {
  if (!offer) return howTo();
  const prompt = offer;
  offer = null; // a prompt can be shown once
  try {
    await prompt.prompt();
  } catch {
    return howTo(); // the browser would not open its dialog: show the steps instead
  }
  const choice = await prompt.userChoice.catch(() => null);
  if (choice && choice.outcome === 'accepted') $('#install-btn').hidden = true;
}

export function init() {
  const btn = $('#install-btn');
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // keep it for our own button instead of the browser's banner
    offer = e;
    btn.hidden = installed();
  });
  window.addEventListener('appinstalled', () => {
    offer = null;
    btn.hidden = true;
    toast(`${APP_NAME} is installed 🎉 Find it with your apps`, 3200);
  });
  btn.addEventListener('click', install);
  btn.hidden = installed(); // already running as the app: nothing to download
}
