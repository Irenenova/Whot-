# Whot

A no-account Whot game for two friends, with a one-player bot option. Rooms and
hands live in server memory; there is no database.

The app supports light and dark themes. It follows the device preference until
the player chooses a theme, then remembers that choice in the browser.
Card plays and draws animate with Motion. Move events expose played cards, but
drawn card details are sent only to the player receiving them; reconnects get
the current table instead of replaying old moves.

## Run locally

Use Node.js 20 or newer. Install dependencies with `npm ci`.

Start both the API and the mobile-accessible Vite client with:

```sh
npm run dev
```

The command prints the LAN address to open on your phone. Keep the computer
and phone on the same Wi-Fi and allow Node.js through Windows Firewall if
prompted. Socket.IO uses the Vite proxy, so the phone connects through that
same LAN address.

Run the rules, bot, and room tests with `npm test`. Create a production bundle
with `npm run build`.

## Deploy

Render is configured as one web service: Express serves the Vite build and
Socket.IO from the same origin. Use these exact commands:

```sh
npm ci && npm run build
npm start
```

In Render, set the **Build Command** to `npm ci && npm run build` and the
**Start Command** to `npm start`, or create the service from `render.yaml`.
Render supplies `PORT`; the server binds to `0.0.0.0` and serves the built app
from `dist/`. Socket.IO stays on that same address.

The app is installable as a PWA. Its service worker caches the app shell and
hashed static assets, fetches the latest app entry point from the network, and
does not intercept Socket.IO or health-check traffic. If an invite link cannot
open inside the installed app, enter its room code in **Join with room code**.

Keep the server on a single instance: rooms are intentionally stored in memory,
so a restart clears active games and multiple instances do not share rooms.
Choose a host that supports long-lived WebSocket connections.
