import { Capacitor } from "@capacitor/core";
import { isNativeShell } from "./runtime";

export function nativeIosShell(): boolean {
  try {
    return isNativeShell() && Capacitor.getPlatform() === "ios";
  } catch {
    return false;
  }
}

export async function nativeAppleSignIn(): Promise<{ idToken: string } | { cancelled: true } | { error: string }> {
  if (!nativeIosShell()) return { error: "Apple sign-in is not configured yet." };
  try {
    const { AppleSignIn, SignInScope } = await import("@capawesome/capacitor-apple-sign-in");
    const result = await AppleSignIn.signIn({
      scopes: [SignInScope.Email, SignInScope.FullName],
    });
    if (!result.idToken) return { error: "Apple did not send a sign-in." };
    return { idToken: result.idToken };
  } catch (error) {
    if (isCancel(error)) return { cancelled: true };
    return { error: "That Apple sign-in could not be checked." };
  }
}

export async function nativeGoogleSignIn(): Promise<{ idToken: string } | { cancelled: true } | { error: string }> {
  if (!isNativeShell()) return { error: "Google sign-in is not configured yet." };
  const webClientId = window.__UHOH__?.googleClientId?.trim() || "";
  const iosClientId = window.__UHOH__?.googleIosClientId?.trim() || "";
  if (!webClientId) return { error: "Google sign-in is not configured yet." };
  if (nativeIosShell() && !iosClientId) {
    return { error: "Google sign-in is not configured yet." };
  }
  try {
    const { SocialLogin } = await import("@capgo/capacitor-social-login");
    await SocialLogin.initialize({
      google: {
        webClientId,
        iOSClientId: iosClientId || undefined,
        iOSServerClientId: webClientId,
        mode: "online",
      },
    });
    const login = await SocialLogin.login({ provider: "google", options: {} });
    const idToken = login.result && "idToken" in login.result ? login.result.idToken : null;
    if (!idToken) return { error: "Google did not send a sign-in." };
    return { idToken };
  } catch (error) {
    if (isCancel(error)) return { cancelled: true };
    return { error: "Google could not open here. Use the email link." };
  }
}

function isCancel(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as { code?: unknown; message?: unknown };
  const code = typeof record.code === "string" ? record.code : "";
  const message = typeof record.message === "string" ? record.message.toLowerCase() : "";
  return code === "USER_CANCELLED" || code === "SIGN_IN_CANCELED" || message.includes("cancel");
}
