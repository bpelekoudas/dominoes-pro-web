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

Guest play, the table socket, and the seat token in `localStorage` work in the native shell. Native In-App Purchases and Sign in with Apple are wired and stay closed until the env vars below are set. The website keeps Stripe Checkout and hides Apple until the Apple Developer account is active.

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

A signed Play upload bundle can be built without Android Studio. Set the four signing env vars below, then:

```bash
npm run build
npx cap sync android
cd android && ./gradlew bundleRelease
```

Gradle reads `ANDROID_KEYSTORE_PATH`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, and `ANDROID_KEY_PASSWORD`. Optional `ANDROID_VERSION_CODE` and `ANDROID_VERSION_NAME` override the defaults in `android/app/build.gradle` (`1` and `1.0`). Leave the four signing vars unset for an unsigned local `bundleRelease`. The GitHub Actions workflow in the Play Console section builds the same signed `.aab` on `ubuntu-latest`.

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

The website already has Sign in with Apple once `APPLE_CLIENT_ID`, `APPLE_TEAM_ID`, `APPLE_KEY_ID`, and `APPLE_PRIVATE_KEY` are set. See [ACCOUNTS.md](../ACCOUNTS.md). The website button stays hidden until those four values are present.

The iOS shell uses native Sign in with Apple (`@capawesome/capacitor-apple-sign-in`). The identity token audience is the bundle id `com.uhohdominoes.app`, not the website Services ID. The server accepts both audiences.

Apple Guideline 4.8 requires Sign in with Apple if Google or another third-party login is offered:

1. Enable Sign in with Apple on App ID `com.uhohdominoes.app`.
2. Keep the website Services ID for the browser. That Services ID stays `APPLE_CLIENT_ID`.
3. Set Render env `APPLE_BUNDLE_ID=com.uhohdominoes.app` or `APPLE_NATIVE_SIGNIN=1`. After the next deploy, `/config.js` sends `appleNativeEnabled: true` and the iOS sheet shows **Sign in with Apple**.
4. The website still hides Apple until the four website Apple values are set.
5. In Xcode, confirm the Sign in with Apple capability on the App target. The entitlements file already lists it.

Until `APPLE_BUNDLE_ID` / `APPLE_NATIVE_SIGNIN` is set, the native Apple button stays off and `/api/auth/apple` stays unconfigured unless the website Apple keys are present.

### Google sign-in in the native shells

Google blocks OAuth inside an embedded WebView (`disallowed_useragent`). The native apps do **not** load Google Identity Services. They use `@capgo/capacitor-social-login`, which opens the system Google account picker and returns an ID token to the existing `/api/auth/google` route.

Create these OAuth clients in the same Google Cloud project as the website client:

| Client | Needed for | Notes |
| --- | --- | --- |
| Web | Website, Android, and the ID token audience | Existing `GOOGLE_CLIENT_ID` |
| iOS | Native iOS Google Sign-In | Bundle id `com.uhohdominoes.app`. Set Render env `GOOGLE_IOS_CLIENT_ID` |
| Android | Lets Google recognize the Play / debug cert | Package `com.uhohdominoes.app` plus SHA-1 of the debug, upload, and Play App Signing keys. The Android client id is not stored in the app |

On iOS, add the reversed iOS client id URL scheme (`com.googleusercontent.apps.…`) to `CFBundleURLTypes` in `ios/App/App/Info.plist` after the Google iOS client exists. Keep the existing `uhohdominoes` scheme.

Until `GOOGLE_CLIENT_ID` is set, native Google stays off and the sheet offers email or guest. Until `GOOGLE_IOS_CLIENT_ID` is set, iOS Google tells the player to use the email link.

Email magic links requested from a native origin use `uhohdominoes://signin?email-token=…` so the installed app can finish sign-in. The email also includes the `https://uhohdominoes.com/?email-token=…` fallback.

### Google Play Console

1. Create the Play Console account for Ironwood Hills, LLC and finish identity / payments / the Chase business account if Play payouts need it.
2. Create the app **UhOh Dominoes**, package `com.uhohdominoes.app`.
3. Create an upload keystore. Store it outside git. Example (run locally, never commit the file):

```bash
keytool -genkey -v -keystore uhoh-upload.jks -alias uhoh -keyalg RSA -keysize 2048 -validity 10000
```

On current JDKs, `keytool` writes a PKCS12 keystore. Use the same value for the store password and the key password unless the keystore is created with `-storetype JKS`.

4. Add these four GitHub repository secrets (**Settings → Secrets and variables → Actions**):

| Secret | Value |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | Base64 of `uhoh-upload.jks`. On macOS: `base64 -i uhoh-upload.jks \| tr -d '\n'`. On Linux: `base64 -w 0 uhoh-upload.jks`. |
| `ANDROID_KEYSTORE_PASSWORD` | Keystore password |
| `ANDROID_KEY_ALIAS` | Key alias (`uhoh` in the example above) |
| `ANDROID_KEY_PASSWORD` | Key password |

5. Open **Actions → Android release bundle → Run workflow**. Optional inputs: `version_code` (default `1`) and `version_name` (default `1.0.0`). Download the signed `app-release.aab` artifact named with that version, then upload it in Play Console.
6. Local signed builds use the same keystore through env vars: `ANDROID_KEYSTORE_PATH`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`. `*.jks`, `*.keystore`, `keystore.properties`, and `key.properties` stay gitignored.
7. Copy the Play App Signing SHA-256 fingerprint.
8. Set Render env `ANDROID_CERT_SHA256` to that fingerprint (comma-separate if Play also lists the upload cert). After deploy, `https://uhohdominoes.com/.well-known/assetlinks.json` must return JSON.
9. Add an intent filter for `https://uhohdominoes.com/r/` (already scaffolded) and verify App Links in Play Console.

### Native In-App Purchases

The website sells Gold Bones through Stripe Checkout. App Store and Play rules require native IAP for digital goods consumed in the app. The native shells never call `/api/shop/checkout`. A Capacitor origin that tries Stripe Checkout gets **403**.

This tree uses **RevenueCat** (`@revenuecat/purchases-capacitor`) instead of separate StoreKit 2 and Play Billing integrations:

- One Capacitor 8 plugin wraps StoreKit and Google Play Billing, including restore.
- RevenueCat verifies the store receipt. The game server then credits Gold Bones.
- Consumable bookkeeping stays on our ledger (`iap_purchases` / `iap_events`), keyed by store transaction id, same idempotent wallet update as Stripe.
- Direct StoreKit + Play Billing would mean two native stacks, two receipt APIs, and two webhook formats to maintain.

Until the keys below are set, the native store shows **Store coming soon**. The website Stripe shop is unchanged.

#### Product IDs

Create these as **consumable** products on both stores. The product id matches the website lookup key.

| Product id | Price | Gold Bones |
| --- | --- | --- |
| `coins_099` | $0.99 | 100 |
| `coins_499` | $4.99 | 600 |
| `coins_999` | $9.99 | 1,400 |
| `coins_1999` | $19.99 | 3,200 |

#### App Store Connect

1. Open the UhOh Dominoes app, then **In-App Purchases**.
2. Create each product id above as a Consumable. Use the prices in the table.
3. Enable the In-App Purchase capability on the Xcode App target.
4. Create an In-App Purchase key if RevenueCat asks for StoreKit 2 server credentials.

#### Google Play Console

1. Open UhOh Dominoes → Monetize → In-app products.
2. Create the same four product ids as managed products / consumables.
3. The Android manifest already requests `com.android.vending.BILLING`.
4. `MainActivity` uses `launchMode=singleTop` so a Play purchase is not cancelled when the banking app opens.

#### RevenueCat

1. Create a RevenueCat project for UhOh Dominoes.
2. Add the iOS app (`com.uhohdominoes.app`) and the Android app (`com.uhohdominoes.app`).
3. Connect App Store Connect and Play Console credentials in RevenueCat.
4. Create products `coins_099`, `coins_499`, `coins_999`, `coins_1999`. An offering is optional; the app fetches those product ids directly.
5. Copy the public SDK keys and the secret API key. Set Render env vars:

| Name | Needed for |
| --- | --- |
| `REVENUECAT_IOS_API_KEY` | Public iOS SDK key (`appl_…`). Safe to expose in `/config.js`. |
| `REVENUECAT_ANDROID_API_KEY` | Public Android SDK key (`goog_…`). Safe to expose in `/config.js`. |
| `REVENUECAT_SECRET_KEY` | Server REST reads of a subscriber's purchases. Never send this to the app. |
| `REVENUECAT_WEBHOOK_AUTH` | Authorization header value configured on the RevenueCat webhook. At least 16 characters. |
| `REVENUECAT_WEBHOOK_SIGNING_SECRET` | Optional. When set, the server also checks `X-RevenueCat-Webhook-Signature`. |

6. Point the RevenueCat webhook at `https://uhohdominoes.com/api/revenuecat/webhook`. Set the same Authorization header value as `REVENUECAT_WEBHOOK_AUTH`.
7. The app identifies the RevenueCat customer as the UhOh user id, so a webhook can credit the same wallet.

The native store opens only when at least one public SDK key, the secret key, and the webhook auth value are all set. Restore Purchases calls RevenueCat restore, then `/api/shop/iap/restore`, which credits any store transaction that is not already on the ledger.

A store build still needs the Apple and Google accounts. Guest play can ship before IAP is open.

### Other store notes

- Privacy policy: `https://uhohdominoes.com/privacy`
- Terms: `https://uhohdominoes.com/terms`
- Age rating: the game already asks players to confirm they are 13 or older.
- Screenshots: portrait phone, 344–412 CSS px wide table, dark felt, no HUD on the copper.

## Local native development against a laptop server

The production shells talk to `https://uhohdominoes.com`. To point a debug build at a laptop, change `PRODUCTION_ORIGIN` in `packages/web/src/native/origins.ts`, rebuild, and `cap sync`. Allow that origin on the laptop if you test from a device. Do not commit a debug origin.

## Render

Do not add `cap sync` to the Render build. Do not set `server.url` to the live site in production; that would turn the store app into a simple website wrapper and risk Guideline 4.2. Native polish (splash, haptics, status bar, deep links, bundled assets) is what keeps the store build a real app.
