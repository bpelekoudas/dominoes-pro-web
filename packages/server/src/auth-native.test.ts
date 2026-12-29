import { describe, expect, it } from "vitest";
import {
  Accounts,
  appleAudiences,
  appleBundleIdFromEnv,
  googleAudiences,
  magicLinkUrl,
} from "./accounts.js";
import { createApp } from "./app.js";
import { Store } from "./db.js";

const SECRET = "test-secret-value-16";

describe("native auth env gates", () => {
  it("keeps the Apple bundle id off until native sign-in is turned on", () => {
    expect(appleBundleIdFromEnv({})).toBeNull();
    expect(appleBundleIdFromEnv({ APPLE_NATIVE_SIGNIN: "1" })).toBe("com.uhohdominoes.app");
    expect(appleBundleIdFromEnv({ APPLE_BUNDLE_ID: "com.uhohdominoes.app" })).toBe("com.uhohdominoes.app");
  });

  it("accepts the website Services ID and the native bundle id as Apple audiences", () => {
    expect(appleAudiences(null, null)).toEqual([]);
    expect(appleAudiences("com.uhoh.service", null)).toEqual(["com.uhoh.service"]);
    expect(appleAudiences(null, "com.uhohdominoes.app")).toEqual(["com.uhohdominoes.app"]);
    expect(appleAudiences("com.uhoh.service", "com.uhohdominoes.app")).toEqual([
      "com.uhoh.service",
      "com.uhohdominoes.app",
    ]);
  });

  it("accepts the web Google client id and the iOS client id", () => {
    expect(googleAudiences("web-client", ["ios-client", "web-client"])).toEqual(["web-client", "ios-client"]);
  });

  it("sends a native magic link through the app scheme", () => {
    expect(magicLinkUrl("https://uhohdominoes.com", "abc")).toBe("https://uhohdominoes.com/?email-token=abc");
    expect(magicLinkUrl("uhohdominoes://signin", "abc")).toBe("uhohdominoes://signin?email-token=abc");
  });
});

describe("Apple identity verification", () => {
  it("stays unconfigured on the website when Apple env vars are missing", async () => {
    const store = new Store(":memory:");
    const accounts = new Accounts(store, { secret: SECRET });
    expect(accounts.config().appleClientId).toBeNull();
    expect(accounts.config().appleNativeEnabled).toBe(false);
    await expect(accounts.signInApple("token", null, false)).resolves.toMatchObject({ outcome: "not-configured" });
  });

  it("accepts a native Apple token when only the bundle id is set, and still hides the website button", async () => {
    const store = new Store(":memory:");
    const accounts = new Accounts(store, {
      secret: SECRET,
      appleBundleId: "com.uhohdominoes.app",
      verifyApple: async (_token, audience) => {
        const allowed = Array.isArray(audience) ? audience : [audience];
        if (!allowed.includes("com.uhohdominoes.app")) throw new Error("audience");
        return { sub: "apple-native-sub", email: "phone@example.com" };
      },
    });
    expect(accounts.config().appleClientId).toBeNull();
    expect(accounts.config().appleNativeEnabled).toBe(true);
    const signed = await accounts.signInApple("native-token", null, false, true);
    expect(signed.outcome).toBe("ok");
    if (signed.outcome !== "ok") throw new Error("Native Apple sign-in failed.");
    expect(signed.user.providers).toContain("apple");
    expect(signed.user.guest).toBe(false);
  });

  it("rejects an Apple token the verifier cannot check", async () => {
    const store = new Store(":memory:");
    const accounts = new Accounts(store, {
      secret: SECRET,
      apple: {
        clientId: "com.uhoh.service",
        teamId: "TEAM",
        keyId: "KEY",
        privateKey: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----",
      },
      verifyApple: async () => {
        throw new Error("bad token");
      },
    });
    await expect(accounts.signInApple("nope", null, false, true)).resolves.toMatchObject({
      outcome: "invalid",
      error: "That Apple sign-in could not be checked.",
    });
  });

  it("publishes native Apple visibility without putting a Services ID on the website", async () => {
    const store = new Store(":memory:");
    const accounts = new Accounts(store, { secret: SECRET, appleBundleId: "com.uhohdominoes.app" });
    const { app } = await createApp({ store, accounts, serveWeb: false });
    try {
      const config = await app.inject({ method: "GET", url: "/config.js" });
      expect(config.statusCode).toBe(200);
      expect(config.body).toContain('"appleClientId":null');
      expect(config.body).toContain('"appleNativeEnabled":true');
      const auth = await app.inject({ method: "GET", url: "/api/auth/config" });
      expect(auth.json().appleClientId).toBeNull();
      expect(auth.json().appleNativeEnabled).toBe(true);
    } finally {
      await app.close();
    }
  });

  it("sends a native email sign-in link through the app scheme", async () => {
    const store = new Store(":memory:");
    const accounts = new Accounts(store, { secret: SECRET, devMagicLink: true });
    const { app } = await createApp({ store, accounts, serveWeb: false });
    try {
      const mailed = await app.inject({
        method: "POST",
        url: "/api/auth/email",
        headers: { origin: "capacitor://localhost", host: "uhohdominoes.com", "x-forwarded-proto": "https" },
        payload: { email: "phone@example.com", age13: true },
      });
      expect(mailed.statusCode).toBe(200);
      expect(String(mailed.json().devLink).startsWith("uhohdominoes://signin?email-token=")).toBe(true);
    } finally {
      await app.close();
    }
  });
});
