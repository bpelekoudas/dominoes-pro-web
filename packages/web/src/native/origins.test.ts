import { describe, expect, it } from "vitest";
import {
  emailTokenFromDeepLink,
  nativeShellOrigin,
  nativeSocketUrl,
  remoteServerPath,
  resolveNativeUrl,
  roomFromDeepLink,
} from "./origins";

describe("native origins", () => {
  it("recognizes Capacitor localhost origins and leaves the live site alone", () => {
    expect(nativeShellOrigin("capacitor://localhost")).toBe(true);
    expect(nativeShellOrigin("https://localhost")).toBe(true);
    expect(nativeShellOrigin("https://uhohdominoes.com")).toBe(false);
    expect(nativeShellOrigin(null)).toBe(false);
  });

  it("sends API, config, health, and the socket to the live server", () => {
    expect(remoteServerPath("/api/guest")).toBe(true);
    expect(remoteServerPath("/config.js")).toBe(true);
    expect(remoteServerPath("/health")).toBe(true);
    expect(remoteServerPath("/ws")).toBe(true);
    expect(remoteServerPath("/sounds/clack.mp3")).toBe(false);
    expect(remoteServerPath("/assets/index.js")).toBe(false);
    expect(resolveNativeUrl("/api/me")).toBe("https://uhohdominoes.com/api/me");
    expect(resolveNativeUrl("/icons/icon-192.png")).toBe("/icons/icon-192.png");
    expect(nativeSocketUrl()).toBe("wss://uhohdominoes.com/ws");
  });
});

describe("roomFromDeepLink", () => {
  it("reads a friend invite from the live site, a query, or the app scheme", () => {
    expect(roomFromDeepLink("https://uhohdominoes.com/r/ab12cd")).toBe("AB12CD");
    expect(roomFromDeepLink("https://uhohdominoes.com/?room=ZX9K2Q")).toBe("ZX9K2Q");
    expect(roomFromDeepLink("uhohdominoes://r/HELLO1")).toBe("HELLO1");
    expect(roomFromDeepLink("https://uhohdominoes.com/")).toBeNull();
  });

  it("reads an email sign-in token from the app scheme or the live site", () => {
    const token = "abcdefghijklmnopqrstuvwxyz";
    expect(emailTokenFromDeepLink(`uhohdominoes://signin?email-token=${token}`)).toBe(token);
    expect(emailTokenFromDeepLink(`https://uhohdominoes.com/?email-token=${token}`)).toBe(token);
    expect(emailTokenFromDeepLink("uhohdominoes://signin")).toBeNull();
  });
});
