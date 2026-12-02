// Lets the game be installed as an app ("Download app"). It stores nothing: every file still
// comes fresh from the network, so a new version shows up as soon as it is deployed.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
