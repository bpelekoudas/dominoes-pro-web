import { App } from "@capacitor/app";
import { Browser } from "@capacitor/browser";
import { SplashScreen } from "@capacitor/splash-screen";
import { StatusBar, Style } from "@capacitor/status-bar";
import { PRODUCTION_ORIGIN, emailTokenFromDeepLink, roomFromDeepLink } from "./origins";
import {
  announceEmailToken,
  announceOpenRoom,
  installNativeNetwork,
  isNativeShell,
  isolateNativeServiceWorker,
  loadNativeConfig,
} from "./runtime";

const PUBLIC_PAGES = new Set(["/terms", "/privacy"]);

export async function prepareNativeShell(): Promise<void> {
  if (!isNativeShell()) return;
  document.documentElement.classList.add("native-shell");
  installNativeNetwork();
  await isolateNativeServiceWorker();
  await loadNativeConfig();
  await paintNativeChrome();
  bindNativeLinks();
  await bindDeepLinks();
}

export async function hideNativeSplash(): Promise<void> {
  if (!isNativeShell()) return;
  try {
    await SplashScreen.hide({ fadeOutDuration: 180 });
  } catch {
    // The splash plugin is absent in a browser preview.
  }
}

async function paintNativeChrome(): Promise<void> {
  try {
    await StatusBar.setStyle({ style: Style.Dark });
    await StatusBar.setBackgroundColor({ color: "#121212" });
    await StatusBar.setOverlaysWebView({ overlay: true });
  } catch {
    // Android WebView still draws edge to edge from the theme.
  }
}

async function bindDeepLinks(): Promise<void> {
  const open = (url: string | undefined) => {
    if (!url) return;
    const emailToken = emailTokenFromDeepLink(url);
    if (emailToken) {
      announceEmailToken(emailToken);
      return;
    }
    const code = roomFromDeepLink(url);
    if (code) announceOpenRoom(code);
  };
  try {
    const launch = await App.getLaunchUrl();
    open(launch?.url);
    await App.addListener("appUrlOpen", (event) => open(event.url));
  } catch {
    // Deep links stay quiet until the native App plugin is in the binary.
  }
}

function bindNativeLinks(): void {
  document.addEventListener(
    "click",
    (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest("a");
      if (!anchor) return;
      const href = anchor.getAttribute("href");
      if (!href) return;
      if (PUBLIC_PAGES.has(href)) {
        event.preventDefault();
        void openPublicPage(href);
      }
    },
    true,
  );
}

export async function openPublicPage(path: string): Promise<void> {
  const url = `${PRODUCTION_ORIGIN}${path.startsWith("/") ? path : `/${path}`}`;
  if (!isNativeShell()) {
    window.location.assign(url);
    return;
  }
  try {
    await Browser.open({ url });
  } catch {
    window.open(url, "_blank", "noopener");
  }
}

export async function openExternalUrl(url: string): Promise<void> {
  if (!isNativeShell()) {
    window.location.assign(url);
    return;
  }
  try {
    await Browser.open({ url });
  } catch {
    window.location.assign(url);
  }
}
