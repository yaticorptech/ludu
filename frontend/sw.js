// Lets the game be installed as an app ("Download app"). It handles no requests and stores
// nothing: every file comes straight from the network, exactly as without it.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
