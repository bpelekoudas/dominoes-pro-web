/**
 * Google and Apple buttons open a popup by default. iOS Safari and an
 * installed home-screen app often block that popup, so those phones use a
 * full-page redirect instead.
 */
export function prefersRedirectSignIn(input: { userAgent: string; standalone: boolean; iosTouchMac?: boolean }): boolean {
  if (input.standalone) return true;
  if (/iPhone|iPad|iPod/i.test(input.userAgent)) return true;
  return input.iosTouchMac === true;
}

/** The Apple button stays off the sheet until the server sends a Services ID. */
export function appleSignInEnabled(appleClientId: string | null | undefined): boolean {
  return typeof appleClientId === "string" && appleClientId.trim().length > 0;
}

/**
 * Native iOS shows Sign in with Apple when the server has a bundle id.
 * The website still waits for the full Apple OAuth env set.
 */
export function appleSignInVisible(input: {
  appleClientId: string | null | undefined;
  nativeIos: boolean;
  appleNativeEnabled: boolean;
}): boolean {
  if (input.nativeIos) return input.appleNativeEnabled === true;
  return appleSignInEnabled(input.appleClientId);
}

/** Google Identity Services is blocked inside a Capacitor WebView. */
export function googleSignInUsesNative(nativeShell: boolean): boolean {
  return nativeShell;
}

export function prefersRedirectSignInNow(): boolean {
  if (typeof navigator === "undefined") return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  const standalone =
    nav.standalone === true ||
    (typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(display-mode: standalone)").matches);
  const iosTouchMac = navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
  return prefersRedirectSignIn({ userAgent: navigator.userAgent, standalone, iosTouchMac });
}
