import { describe, expect, it } from "vitest";
import {
  appleSignInEnabled,
  appleSignInVisible,
  googleSignInUsesNative,
  prefersRedirectSignIn,
} from "./auth-surface";

describe("sign-in surface", () => {
  it("uses a redirect on iPhone Safari and in a home-screen app", () => {
    const iphone =
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
    expect(prefersRedirectSignIn({ userAgent: iphone, standalone: false })).toBe(true);
    expect(prefersRedirectSignIn({ userAgent: "Mozilla/5.0 (Linux; Android 15) Chrome/130.0.0.0 Mobile", standalone: true })).toBe(true);
    expect(prefersRedirectSignIn({ userAgent: "Mozilla/5.0 (Macintosh)", standalone: false, iosTouchMac: true })).toBe(true);
  });

  it("hides Apple until a client id is configured", () => {
    expect(appleSignInEnabled(null)).toBe(false);
    expect(appleSignInEnabled(undefined)).toBe(false);
    expect(appleSignInEnabled("")).toBe(false);
    expect(appleSignInEnabled("   ")).toBe(false);
    expect(appleSignInEnabled("com.example.service")).toBe(true);
  });

  it("keeps Apple off the website until a Services ID is set, and shows it on native iOS when the bundle id is on", () => {
    expect(
      appleSignInVisible({ appleClientId: null, nativeIos: false, appleNativeEnabled: true }),
    ).toBe(false);
    expect(
      appleSignInVisible({ appleClientId: "com.uhoh.service", nativeIos: false, appleNativeEnabled: false }),
    ).toBe(true);
    expect(
      appleSignInVisible({ appleClientId: null, nativeIos: true, appleNativeEnabled: false }),
    ).toBe(false);
    expect(
      appleSignInVisible({ appleClientId: null, nativeIos: true, appleNativeEnabled: true }),
    ).toBe(true);
  });

  it("uses native Google sign-in only inside the Capacitor shell", () => {
    expect(googleSignInUsesNative(true)).toBe(true);
    expect(googleSignInUsesNative(false)).toBe(false);
  });

  it("keeps the popup on Android Chrome in a normal tab", () => {
    const android = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36";
    expect(prefersRedirectSignIn({ userAgent: android, standalone: false })).toBe(false);
  });
});
