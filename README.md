# Campus Ticket Watch

[![Content: CC BY 4.0](https://img.shields.io/badge/content-CC%20BY%204.0-ef9421.svg)](docs/LICENSE.md)
[![Code: MIT](https://img.shields.io/badge/code-MIT-5b4cf5.svg)](LICENSE)
[![Live app](https://img.shields.io/badge/live-campus--ticket--watch.web.app-12a150.svg)](https://campus-ticket-watch.web.app)

**An open resource:** the guide and documentation are licensed under [Creative Commons Attribution 4.0 (CC BY 4.0)](docs/LICENSE.md), and the code under the [MIT License](LICENSE). Use it, adapt it and share it; just credit the authors.

A small Progressive Web App for RIT Kosovo students: report parking enforcement near campus on a map, and get a push alert when someone reports it near you.

*Student project, not affiliated with or endorsed by RIT.*

**Live app:** https://campus-ticket-watch.web.app · **Student guide:** [one-page PDF](docs/Ticket-Watch-Student-Guide.pdf)

## Features

- **Sign in with Google** (Firebase Auth). Names are never shown on reports.
- **Map** of the area around campus (Leaflet + OpenStreetMap). Reports are limited to about 3 km around RIT Kosovo, and the security rules enforce this too.
- **Status at a glance.** A card at the bottom shows the latest report ("Enforcement reported · 12 min ago"), so you don't have to scan the map.
- **Report button.** Tap **Report**, pick a large icon, and the report is placed where you're standing (GPS). You can also tap the map to report somewhere else.
- **Report** by tapping the map. Pick one of three types: _Enforcement here now_, _Tickets on cars_ or _Looks clear_. You can add a note of up to 80 characters. Photos aren't supported.
- **Reports expire after 2 hours.**
- **"Still here" / "Gone".** Others can confirm a report or say it's gone, with one vote per person. Two "Gone" votes with no later "Still here" clear the report early.
- **Waze-style pins.** Each report is an icon bubble showing its age ("12m"), fading as it gets older.
- **Live location and nearby warning.** Your blue dot updates as you move. While the app is open, a banner warns you when you're within 150 m of enforcement or tickets, and the phone vibrates.
- **Push alerts** reach users whose chosen alert spot is within their radius of the report (250 m – 2 km, 500 m by default). Alerts arrive even when the app is closed.
- **Calm alerts:** "Looks clear" shows on the map but doesn't buzz anyone, and each person gets at most one alert per minute. That matters when a whole class is testing at once.
- **Community-moderated, like Waze:** there are no admins. Two "Gone" votes remove any report, whether it's outdated or just silly.
- **Limits:** up to 3 reports per user every 15 minutes, at least 30 seconds apart. That's at most 12 an hour, but you can still react when an officer moves on. (This replaces the original "1 report every 5 minutes" rule.)
- **No duplicate pins.** If the same thing was already reported within 75 m in the last 15 minutes, the app asks you to confirm that report ("Still here") instead of adding a second pin.
- **"Looks clear" tidies up.** Reporting "Looks clear" right next to an active enforcement or tickets report offers to mark that report "Gone".
- **Fix your mistakes.** For 10 minutes, until someone votes on it, you can change your report's type or note, or move the pin up to about 200 m.
- **No links in notes**, so notes can't be used for spam. Only the person who posted a report can delete it.
- **Can be installed** on a phone home screen and works offline (shows the last loaded state).

> **Report the place, never names or photos of officers.**

### iPhone limitation

On iPhone and iPad, web push **only works after the app is added to the Home Screen**, on **iOS/iPadOS 16.4 or newer**. Safari tabs can't receive push. To get alerts:
1. Open the app in Safari and tap **Share → Add to Home Screen**.
2. Open *Ticket Watch* from the Home Screen icon.
3. Tap the 🔔 and choose **Turn on alerts**.

Android and desktop Chrome, Edge and Firefox can get alerts straight from the browser tab.

### Design

A friendly navigation-app look built around RIT Kosovo. The app opens centered on campus, which has its own landmark marker and a shaded outline. A chip at the top summarizes what's happening around campus ("Around RIT Kosovo · All clear"). The interface has round floating buttons, a big **Report** button, and a bottom panel with swipeable cards for nearby reports. Violet is used for actions; red, amber and green only ever mean a report type. Interface text meets WCAG AA contrast. Light and dark mode follow the system setting. The font is [Nunito](https://fonts.google.com/specimen/Nunito) (SIL Open Font License), bundled with the app.

The map is a Waze-like vector map using the OSM Bright style: OpenStreetMap data from [OpenFreeMap](https://openfreemap.org), which is free and needs no API key, drawn by [MapLibre](https://maplibre.org) underneath Leaflet. It has a clear road hierarchy, shows almost no shop or restaurant icons, keeps parking markers, and has a proper night palette. Every map label uses near-black text with a white outline by day, or white text with a dark outline by night, so it meets WCAG AAA contrast (above 7:1). All interface text meets WCAG AA (above 4.5:1). If WebGL or the vector tiles aren't available, the app falls back to standard OpenStreetMap raster tiles.

## How it works

```
Browser (PWA on Firebase Hosting)
  ├── Firebase Auth (Google) ── ID token
  ├── Firestore ── reports, confirmations, alert settings (security rules enforce everything)
  └── POST /api/notify (ID token, reportId)
          │
          ▼
Vercel serverless function (free Hobby plan)
  ├── verifies the ID token and that the caller owns the report
  ├── marks the report as notified (at most one alert per report)
  ├── finds subscribers near the report (geohash query + exact distance)
  └── sends via FCM HTTP v1 API (firebase-admin messaging.sendEach)
```

All of it runs on free tiers with no credit card: Firebase **Spark** (Hosting, Auth, Firestore, Cloud Messaging) and Vercel **Hobby**. It doesn't use Cloud Functions, which need the paid Blaze plan.

### Firestore data

| Path | Who can read | Who can write | What's in it |
|---|---|---|---|
| `reports/{id}` | signed-in users | create: yourself, 3 per 15 min, 30 s apart · delete: owner · update: one vote, or the owner's fix within 10 min | `uid, type, note, lat, lng, createdAt, confirmCount, lastConfirmedAt, goneCount, lastGoneAt` |
| `reports/{id}/confirms/{uid}` | signed-in users | yourself, once, not on your own report | `at, vote` ("here" or "gone") |
| `limits/{uid}` | owner | only together with creating a report | `lastReportAt, lastReportId, windowStart, count` |
| `subscribers/{uid}` | owner | owner | alert spot `lat, lng, geohash`, `radius`, FCM `tokens` |

The rules are in [firestore.rules](firestore.rules) and tested in [tests/rules.test.mjs](tests/rules.test.mjs). The rate limit is enforced by the rules, not only by the app. A report must be written in the same batch as `limits/{uid}`, which keeps a 15-minute window (`windowStart` and `count`) and the time of the last report. The rules refuse a 4th report in the window, a report less than 30 seconds after the previous one, and any attempt to reset or fake the counter. Duplicate prompts are a convenience in the app; the hard limits are in the rules.

**Expiry:** the app only queries and shows reports from the last 2 hours. Expired reports are deleted when `/api/notify` runs and once a day by a Vercel Cron job (`/api/cleanup`).

## Project layout

```
index.html, src/        the PWA (Vite + plain JavaScript)
public/sw.js            service worker: offline shell + background push
public/manifest.webmanifest, public/icons/
firestore.rules         security rules
firebase.json           Hosting + Firestore + emulator config
push-server/            Vercel functions (api/notify.js, api/cleanup.js)
tests/                  Firestore rules tests (emulator)
scripts/make-icons.mjs  generates the PNG icons
```

## Run it yourself

You need Node.js 20+, the Firebase CLI (`npm i -g firebase-tools`) and the Vercel CLI (`npm i -g vercel`). The emulators also need Java 11+.

### 1. Try it locally with no Firebase account

```bash
npm install
npm run dev:emulators   # starts Auth + Firestore emulators and the app at http://localhost:5173
npm run test:rules      # runs the security-rules tests
npm run test:e2e        # full Chrome test with simulated GPS (needs dev:emulators running)
# push server logic (emulator running): cd push-server && FIRESTORE_EMULATOR_HOST=127.0.0.1:8085 GCLOUD_PROJECT=demo-push-test npm test
```

In emulator mode you can sign in from the browser console with `__ctwDevSignIn('alice')`.

### 2. Firebase project (console)

1. Create a project at <https://console.firebase.google.com>. Google Analytics isn't needed.
2. **Add app → Web**. Copy the config values into `.env.local` (see [.env.example](.env.example)).
3. **Build → Authentication → Get started → Google → Enable.**
4. **Build → Firestore Database → Create database** (production mode, a location close to Kosovo, e.g. `eur3` or `europe-west`).
5. **Project settings → Cloud Messaging → Web Push certificates → Generate key pair.** Put the public key in `VITE_FIREBASE_VAPID_KEY`.
6. **Project settings → Service accounts → Generate new private key.** Keep this file **outside the repo** and never commit it. It's only used as a Vercel environment variable.

```bash
firebase use --add                # select your project
npm run deploy:rules              # Firestore rules + indexes
npm run deploy:hosting            # builds and deploys to https://<project-id>.web.app
```

### 3. Push server (Vercel)

```bash
cd push-server
vercel link                      # create/link a project
# Service account key as base64 (PowerShell):
[Convert]::ToBase64String([IO.File]::ReadAllBytes("C:\path\to\key.json")) | vercel env add FIREBASE_SERVICE_ACCOUNT_BASE64 production
vercel env add ALLOWED_ORIGINS production   # e.g. https://<project-id>.web.app,https://<project-id>.firebaseapp.com
vercel env add CRON_SECRET production       # any long random string
vercel deploy --prod
```

Then set `VITE_NOTIFY_URL=https://<your-vercel-app>.vercel.app/api/notify` in `.env.local` and run `npm run deploy:hosting` again.

## Privacy and safety

- Reports contain a place, a type and an optional short note. They have no names and no photos. Your user ID is stored to enforce limits and allow deleting, but it's never shown.
- Your alert spot and push tokens are readable only by you (and by the push server).
- Everything you post disappears after 2 hours.
- The app is for avoiding parking tickets, not for harassing anyone. **Report the place, never names or photos of officers.**

## Team

Gjin Morina, Leon Pllana and Pascal Cuni, for the Free and Open Source Culture course at RIT Kosovo.

## License

This is an open resource with two licenses:

- **Code:** [MIT License](LICENSE). Use, change and share it freely.
- **Guide and documentation** (the student guide in [docs/](docs/), this README): [Creative Commons Attribution 4.0 (CC BY 4.0)](docs/LICENSE.md). Share and adapt them for any purpose, as long as you credit Gjin Morina, Leon Pllana and Pascal Cuni.

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available under the ODbL. Vector tiles: [OpenFreeMap](https://openfreemap.org) and [© OpenMapTiles](https://www.openmaptiles.org/). The fallback raster tiles come from the OpenStreetMap Foundation's tile server, under its [tile usage policy](https://operations.osmfoundation.org/policies/tiles/). Libraries: [Leaflet](https://leafletjs.com) (BSD-2-Clause) and [MapLibre GL JS](https://maplibre.org) (BSD-3-Clause). Font: [Nunito](https://fonts.google.com/specimen/Nunito) (SIL Open Font License).
