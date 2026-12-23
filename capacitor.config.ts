import type { CapacitorConfig } from "@capacitor/cli";

/**
 * Native shells load the Vite build from disk. They talk to the live API at
 * https://uhohdominoes.com. The Render web service still serves the browser
 * app from packages/web/dist and does not run `cap sync`.
 */
const config: CapacitorConfig = {
  appId: "com.uhohdominoes.app",
  appName: "UhOh Dominoes",
  webDir: "packages/web/dist",
  backgroundColor: "#121212",
  loggingBehavior: "debug",
  server: {
    hostname: "localhost",
    iosScheme: "capacitor",
    androidScheme: "https",
    allowNavigation: [
      "uhohdominoes.com",
      "www.uhohdominoes.com",
      "accounts.google.com",
      "appleid.apple.com",
    ],
  },
  ios: {
    contentInset: "never",
    preferredContentMode: "mobile",
    backgroundColor: "#121212",
    scheme: "UhOh Dominoes",
  },
  android: {
    backgroundColor: "#121212",
    allowMixedContent: false,
  },
  plugins: {
    CapacitorHttp: {
      enabled: true,
    },
    CapacitorCookies: {
      enabled: true,
    },
    SplashScreen: {
      launchAutoHide: false,
      launchShowDuration: 0,
      backgroundColor: "#121212",
      showSpinner: false,
      androidScaleType: "CENTER_CROP",
      splashFullScreen: true,
      splashImmersive: true,
    },
    StatusBar: {
      style: "DARK",
      backgroundColor: "#121212",
      overlaysWebView: true,
    },
    SocialLogin: {
      providers: {
        google: true,
        facebook: false,
        apple: false,
        twitter: false,
      },
    },
  },
};

export default config;
