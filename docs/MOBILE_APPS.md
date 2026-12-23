# UhOh Dominoes phone apps

Ironwood Hills, LLC can ship the same game to the Apple App Store and Google Play from this repo. The live website at [uhohdominoes.com](https://uhohdominoes.com) and the Render deploy are unchanged: `npm run build` and `npm start` still serve the browser app.

The store accounts are not open yet. This tree does **not** need Apple Developer, Google Play, signing certificates, or store IDs to build the native projects.

| Setting | Value |
| --- | --- |
| App name | UhOh Dominoes |
| Bundle / application id | `com.uhohdominoes.app` |
| Native projects | `ios/`, `android/` |
| Web assets inside the app | `packages/web/dist` |
| Live API | `https://uhohdominoes.com` |

## Architecture

The browser app is same-origin: the page, `/api`, `/config.js`, and `/ws` all come from the host that served the HTML. Cookies stay `SameSite=Lax`. The service worker caches the shell.

The iOS and Android apps are different. Capacitor loads the Vite build from disk:

- iOS origin: `capacitor://localhost`
- Android origin: `https://localhost`

Those shells call the live server for `/api`, `/config.js`, `/health`, and `wss://uhohdominoes.com/ws`. Sounds, tiles, and the React bundle stay on the phone.

What that requires, and what this branch does:

1. **CORS and origin checks.** The server allows the Capacitor origins, answers preflight, and still rejects a stranger. Website requests keep the old same-origin rules.
2. **Session cookies.** A native HTTPS call gets `SameSite=None; Secure` so a credentialed WebView request can keep the guest. Website cookies stay `SameSite=Lax`.
3. **CapacitorHttp and CapacitorCookies.** Native `fetch` uses the OS HTTP stack, which avoids WKWebView third-party cookie blocking. The browser build never turns this on.
4. **Service worker.** The native shell does not register `sw.js`, and it unregisters any leftover worker. The website still registers and updates the worker exactly as before.
5. **Invite links.** Copied room links keep using `https://uhohdominoes.com/r/CODE`, not `capacitor://localhost`.

Guest play, the table socket, and the seat token in `localStorage` work in the native shell. Google / Apple / email sign-in, Stripe Checkout, Sign in with Apple, and native In-App Purchases still need the store accounts. Those steps are listed below.

## What is ready now

- Capacitor 8 iOS and Android projects (`com.uhohdominoes.app`)
- Dark status bar, splash, and home-screen icons from the UH OH tile logo
- Safe-area / notch / home-indicator CSS (`viewport-fit=cover` was already on the web app)
- Native haptics for tile placement, scoring, and UH-OH moments, with the existing web vibrate path left alone
- Deep-link listener for `https://uhohdominoes.com/r/CODE` and the placeholder scheme `uhohdominoes://r/CODE`
- Placeholder `/.well-known/apple-app-site-association` and `/.well-known/assetlinks.json` routes that stay **404** until the env vars below are set

## Build and run

Node 22 is required, same as the website. Use a Mac with Xcode for iOS. Android Studio can run on Mac, Windows, or Linux.

```bash
npm install
npm run build:mobile
```

`build:mobile` builds the website packages, then copies `packages/web/dist` into the native projects. It does **not** change Render. Leave `render.yaml` on `npm ci && npm run build` and `npm start`.

### iOS (Mac + Xcode)

```bash
npm run cap:ios
```

In Xcode:

1. Open `ios/App/App.xcodeproj` (or the workspace Capacitor generated).
2. Select the **App** target.
3. Set the Team to Ironwood Hills, LLC once the Apple Developer Program membership is active.
4. Confirm the bundle id is `com.uhohdominoes.app`.
5. Run on a simulator or a plugged-in iPhone.

A Linux machine can generate and `cap sync` the iOS project. It cannot compile, archive, or upload an IPA. That needs macOS and Xcode.

### Android

```bash
npm run cap:android
```

In Android Studio, open the `android/` folder, wait for Gradle sync, and run the `app` configuration on an emulator or a USB device. Debug builds use the debug keystore. Play upload needs a release keystore (below).

From Linux, after the Android SDK is installed:

```bash
cd android && ./gradlew assembleDebug
```

## Icons and splash

Source art lives in `resources/`:

- `resources/icon.png` — 1024×1024 UH OH tile
- `resources/splash.png` — dark field with the same mark

Regenerate every native size with:

```bash
npm run mobile:assets
npx cap sync
```

## Checklist once the LLC store accounts are active

Do these in order. None of them belong in git as secrets.

### Apple Developer Program

1. Enroll Ironwood Hills, LLC in the [Apple Developer Program](https://developer.apple.com/programs/). Wait for the D-U-N-S / organization approval.
2. In Certificates, Identifiers & Profiles, register App ID `com.uhohdominoes.app`.
3. Turn on **Associated Domains**, **Sign in with Apple**, and later **In-App Purchase**.
4. In Xcode, set the Team, enable Automatic Signing, and create an App Store Connect app named UhOh Dominoes.
5. Add Associated Domain `applinks:uhohdominoes.com` on the App target.
6. Set Render env `APPLE_TEAM_ID` (already used by Sign in with Apple). After the next deploy, `https://uhohdominoes.com/.well-known/apple-app-site-association` must return JSON, not HTML.
7. Confirm `https://uhohdominoes.com/r/TEST12` opens the installed app on a phone.

### Sign in with Apple (native)

The website already has Sign in with Apple once `APPLE_CLIENT_ID`, `APPLE_TEAM_ID`, `APPLE_KEY_ID`, and `APPLE_PRIVATE_KEY` are set. See [ACCOUNTS.md](../ACCOUNTS.md).

For the store app, Apple Guideline 4.8 requires Sign in with Apple if Google or another third-party login is offered:

1. Enable Sign in with Apple on the App ID.
2. Keep the website Services ID for the browser.
3. Add a native Sign in with Apple plugin in a later phase, and send the identity token to the existing `/api/auth/apple` route.
4. Until that plugin ships, keep Google sign-in off the native sheet or offer email / guest only.

### Google Play Console

1. Create the Play Console account for Ironwood Hills, LLC and finish identity / payments / the Chase business account if Play payouts need it.
2. Create the app **UhOh Dominoes**, package `com.uhohdominoes.app`.
3. Create an upload keystore. Store it outside git. Example (run locally, never commit the file):

```bash
keytool -genkey -v -keystore uhoh-upload.jks -alias uhoh -keyalg RSA -keysize 2048 -validity 10000
```

4. Put signing config in Android Studio (`Build > Generate Signed Bundle`) or in a local `keystore.properties` that stays gitignored.
5. Copy the Play App Signing SHA-256 fingerprint.
6. Set Render env `ANDROID_CERT_SHA256` to that fingerprint (comma-separate if Play also lists the upload cert). After deploy, `https://uhohdominoes.com/.well-known/assetlinks.json` must return JSON.
7. Add an intent filter for `https://uhohdominoes.com/r/` (already scaffolded) and verify App Links in Play Console.

### Native In-App Purchases

The website sells Gold Bones through Stripe Checkout. App Store and Play rules require native IAP for digital goods consumed in the app.

Until IAP is built:

- Do not submit a store build that opens Stripe Checkout for Gold Bones.
- Guest play, vs computer, and private tables can ship first.
- Next phase: StoreKit / Play Billing products that credit the same Gold Bones ledger the server already uses.

### Other store notes

- Privacy policy: `https://uhohdominoes.com/privacy`
- Terms: `https://uhohdominoes.com/terms`
- Age rating: the game already asks players to confirm they are 13 or older.
- Screenshots: portrait phone, 344–412 CSS px wide table, dark felt, no HUD on the copper.

## Local native development against a laptop server

The production shells talk to `https://uhohdominoes.com`. To point a debug build at a laptop, change `PRODUCTION_ORIGIN` in `packages/web/src/native/origins.ts`, rebuild, and `cap sync`. Allow that origin on the laptop if you test from a device. Do not commit a debug origin.

## Render

Do not add `cap sync` to the Render build. Do not set `server.url` to the live site in production; that would turn the store app into a simple website wrapper and risk Guideline 4.2. Native polish (splash, haptics, status bar, deep links, bundled assets) is what keeps the store build a real app.
