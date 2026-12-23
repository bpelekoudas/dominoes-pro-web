import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { Accounts, SESSION_COOKIE } from "./accounts.js";
import { Store } from "./db.js";
import { nativeCorsHeaders, nativeShellOrigin } from "./native-origin.js";

function accountsFor(store: Store): Accounts {
  return new Accounts(store, { secret: "test-secret-test-secret" });
}

describe("native shell origins", () => {
  it("allows the Capacitor localhost origins and rejects a stranger", () => {
    expect(nativeShellOrigin("capacitor://localhost")).toBe(true);
    expect(nativeShellOrigin("ionic://localhost")).toBe(true);
    expect(nativeShellOrigin("https://localhost")).toBe(true);
    expect(new URL("capacitor://localhost").origin).toBe("null");
    expect(nativeShellOrigin("https://evil.example")).toBe(false);
    expect(nativeCorsHeaders("capacitor://localhost")["access-control-allow-credentials"]).toBe("true");
  });

  it("lets a native guest call succeed, answers CORS, and keeps Lax cookies on the website", async () => {
    const store = new Store(":memory:");
    const { app } = await createApp({ store, accounts: accountsFor(store), serveWeb: false });

    const preflight = await app.inject({
      method: "OPTIONS",
      url: "/api/guest",
      headers: {
        origin: "capacitor://localhost",
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type",
      },
    });
    expect(preflight.statusCode).toBe(204);
    expect(preflight.headers["access-control-allow-origin"]).toBe("capacitor://localhost");
    expect(preflight.headers["access-control-allow-credentials"]).toBe("true");

    const nativeGuest = await app.inject({
      method: "POST",
      url: "/api/guest",
      headers: { origin: "capacitor://localhost", host: "uhohdominoes.com", "x-forwarded-proto": "https" },
      payload: { displayName: "Phone", age13: true },
    });
    expect(nativeGuest.statusCode).toBe(200);
    expect(nativeGuest.headers["access-control-allow-origin"]).toBe("capacitor://localhost");
    const nativeCookie = String(nativeGuest.headers["set-cookie"]);
    expect(nativeCookie).toContain(`${SESSION_COOKIE}=`);
    expect(nativeCookie).toContain("SameSite=None");
    expect(nativeCookie).toContain("Secure");

    const webGuest = await app.inject({
      method: "POST",
      url: "/api/guest",
      headers: { origin: "https://uhohdominoes.com", host: "uhohdominoes.com" },
      payload: { displayName: "Web", age13: true },
    });
    expect(webGuest.statusCode).toBe(200);
    expect(String(webGuest.headers["set-cookie"])).toContain("SameSite=Lax");
    expect(webGuest.headers["access-control-allow-origin"]).toBeUndefined();

    const wellKnown = await app.inject({ method: "GET", url: "/.well-known/apple-app-site-association" });
    expect(wellKnown.statusCode).toBe(404);

    await app.close();
  });
});
