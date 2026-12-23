import { describe, expect, it } from "vitest";
import { TEST_GOLD } from "@uhoh/rules";
import { COIN_PACKS, packByProductId } from "./coins.js";
import { createApp } from "./app.js";
import { Store } from "./db.js";
import {
  NativeShop,
  hmacMatches,
  iapFromEnv,
  nativePacks,
  signWebhookHmac,
  type IapVerifier,
  type VerifiedIapPurchase,
} from "./iap-shop.js";

const AUTH = "webhook-auth-secret";
const HMAC = "hmac-signing-secret";

function goldOf(store: Store, userId: string): number {
  const row = store.db.prepare(`SELECT gold_bones FROM wallets WHERE user_id = ?`).get(userId) as
    | { gold_bones: number }
    | undefined;
  return row?.gold_bones ?? 0;
}

function seedWallet(store: Store, userId: string, gold = 10): void {
  const existing = store.db.prepare(`SELECT user_id FROM wallets WHERE user_id = ?`).get(userId);
  if (existing) {
    store.db.prepare(`UPDATE wallets SET gold_bones = ? WHERE user_id = ?`).run(gold, userId);
    return;
  }
  store.db
    .prepare(`INSERT INTO wallets (user_id, bones, gold_bones, created_at, earned_today) VALUES (?, 0, ?, ?, 0)`)
    .run(userId, gold, new Date().toISOString());
}

function purchaseCount(store: Store): number {
  const row = store.db.prepare(`SELECT COUNT(*) AS count FROM iap_purchases`).get() as { count: number };
  return row.count;
}

function fakeVerifier(rows: VerifiedIapPurchase[]): IapVerifier {
  return {
    async findPurchase(_userId, transactionId, productId) {
      return rows.find((row) => row.transactionId === transactionId && row.productId === productId) ?? null;
    },
    async listPurchases() {
      return rows;
    },
  };
}

function openShop(store: Store, rows: VerifiedIapPurchase[], signingSecret: string | null = null): NativeShop {
  const shop = new NativeShop(store, null, null, signingSecret);
  shop.noteKeys("appl_test", "goog_test", 12, AUTH.length);
  shop.openWith(fakeVerifier(rows), AUTH, signingSecret);
  return shop;
}

async function guest(app: Awaited<ReturnType<typeof createApp>>["app"]) {
  const created = await app.inject({ method: "POST", url: "/api/guest", payload: { displayName: "Ada", age13: true } });
  expect(created.statusCode).toBe(200);
  const id = created.json().user.id as string;
  const cookie = String(created.headers["set-cookie"]).split(";")[0] ?? "";
  return { id, cookie };
}

describe("native pack mapping", () => {
  it("maps every Stripe lookup key to the same store product id and coin count", () => {
    expect(nativePacks().map((pack) => pack.productId)).toEqual(COIN_PACKS.map((pack) => pack.lookupKey));
    expect(packByProductId("coins_099")?.coins).toBe(100);
    expect(packByProductId("coins_499")?.coins).toBe(600);
    expect(packByProductId("coins_999")?.coins).toBe(1400);
    expect(packByProductId("coins_1999")?.coins).toBe(3200);
    expect(packByProductId("not-a-pack")).toBeNull();
  });
});

describe("native IAP env gate", () => {
  it("stays closed when RevenueCat keys are missing", () => {
    const store = new Store(":memory:");
    const shop = iapFromEnv(store, {});
    expect(shop.open).toBe(false);
    expect(shop.catalog()).toEqual({ open: false, packs: [], restore: true });
    expect(shop.statusReport().reason).toBe("no_sdk_key");
  });
});

describe("native IAP fulfillment", () => {
  it("credits Gold Bones once per store transaction and ignores a client coin count", async () => {
    const store = new Store(":memory:");
    const shop = openShop(store, [{ transactionId: "txn_1", productId: "coins_099", store: "app_store" }]);
    const { app } = await createApp({ store, iap: shop, serveWeb: false });
    try {
      const buyer = await guest(app);
      seedWallet(store, buyer.id, 10);
      const first = await app.inject({
        method: "POST",
        url: "/api/shop/iap",
        headers: { cookie: buyer.cookie },
        payload: { productId: "coins_099", transactionId: "txn_1", coins: 999999 },
      });
      const second = await app.inject({
        method: "POST",
        url: "/api/shop/iap",
        headers: { cookie: buyer.cookie },
        payload: { productId: "coins_099", transactionId: "txn_1" },
      });
      expect(first.statusCode).toBe(200);
      expect(second.statusCode).toBe(200);
      expect(first.json().granted).toBe(100);
      expect(second.json().granted).toBe(0);
      expect(goldOf(store, buyer.id)).toBe(10 + 100);
      expect(goldOf(store, buyer.id)).not.toBe(10 + 999999);
      expect(purchaseCount(store)).toBe(1);
    } finally {
      await app.close();
    }
  });

  it("grants nothing when RevenueCat does not know the transaction", async () => {
    const store = new Store(":memory:");
    const shop = openShop(store, []);
    const { app } = await createApp({ store, iap: shop, serveWeb: false });
    try {
      const buyer = await guest(app);
      seedWallet(store, buyer.id, 10);
      const response = await app.inject({
        method: "POST",
        url: "/api/shop/iap",
        headers: { cookie: buyer.cookie },
        payload: { productId: "coins_099", transactionId: "txn_missing" },
      });
      expect(response.statusCode).toBe(400);
      expect(goldOf(store, buyer.id)).toBe(10);
      expect(purchaseCount(store)).toBe(0);
    } finally {
      await app.close();
    }
  });

  it("restore credits a purchase the webhook has not granted yet, then stays idempotent", async () => {
    const store = new Store(":memory:");
    const shop = openShop(store, [{ transactionId: "txn_restore", productId: "coins_499", store: "play_store" }]);
    const { app } = await createApp({ store, iap: shop, serveWeb: false });
    try {
      const buyer = await guest(app);
      seedWallet(store, buyer.id, TEST_GOLD);
      const first = await app.inject({
        method: "POST",
        url: "/api/shop/iap/restore",
        headers: { cookie: buyer.cookie },
      });
      const second = await app.inject({
        method: "POST",
        url: "/api/shop/iap/restore",
        headers: { cookie: buyer.cookie },
      });
      expect(first.statusCode).toBe(200);
      expect(first.json().granted).toBe(600);
      expect(second.json().granted).toBe(0);
      expect(goldOf(store, buyer.id)).toBe(TEST_GOLD + 600);
      expect(purchaseCount(store)).toBe(1);
    } finally {
      await app.close();
    }
  });
});

describe("native IAP webhook", () => {
  it("rejects a missing or wrong authorization header and grants nothing", async () => {
    const store = new Store(":memory:");
    const shop = openShop(store, []);
    const { app } = await createApp({ store, iap: shop, serveWeb: false });
    try {
      const buyer = await guest(app);
      seedWallet(store, buyer.id, 10);
      const payload = {
        event: {
          id: "evt_bad",
          type: "NON_RENEWING_PURCHASE",
          app_user_id: buyer.id,
          product_id: "coins_099",
          transaction_id: "txn_bad",
        },
      };
      const missing = await app.inject({
        method: "POST",
        url: "/api/revenuecat/webhook",
        headers: { "content-type": "application/json" },
        payload,
      });
      const wrong = await app.inject({
        method: "POST",
        url: "/api/revenuecat/webhook",
        headers: { "content-type": "application/json", authorization: "Bearer nope" },
        payload,
      });
      expect(missing.statusCode).toBe(401);
      expect(wrong.statusCode).toBe(401);
      expect(goldOf(store, buyer.id)).toBe(10);
      expect(purchaseCount(store)).toBe(0);
    } finally {
      await app.close();
    }
  });

  it("credits a signed consumable webhook once", async () => {
    const store = new Store(":memory:");
    const shop = openShop(store, []);
    const { app } = await createApp({ store, iap: shop, serveWeb: false });
    try {
      const buyer = await guest(app);
      seedWallet(store, buyer.id, 10);
      const payload = {
        event: {
          id: "evt_ok",
          type: "NON_RENEWING_PURCHASE",
          app_user_id: buyer.id,
          product_id: "coins_999",
          transaction_id: "txn_hook",
          store: "APP_STORE",
        },
      };
      const first = await app.inject({
        method: "POST",
        url: "/api/revenuecat/webhook",
        headers: { "content-type": "application/json", authorization: AUTH },
        payload,
      });
      const second = await app.inject({
        method: "POST",
        url: "/api/revenuecat/webhook",
        headers: { "content-type": "application/json", authorization: AUTH },
        payload,
      });
      expect(first.statusCode).toBe(200);
      expect(second.statusCode).toBe(200);
      expect(goldOf(store, buyer.id)).toBe(10 + 1400);
      expect(purchaseCount(store)).toBe(1);
    } finally {
      await app.close();
    }
  });

  it("rejects a webhook whose HMAC does not match", async () => {
    const store = new Store(":memory:");
    const shop = openShop(store, [], HMAC);
    const { app } = await createApp({ store, iap: shop, serveWeb: false });
    try {
      const buyer = await guest(app);
      seedWallet(store, buyer.id, 10);
      const payload = JSON.stringify({
        event: {
          id: "evt_hmac",
          type: "NON_RENEWING_PURCHASE",
          app_user_id: buyer.id,
          product_id: "coins_099",
          transaction_id: "txn_hmac",
        },
      });
      const bad = await app.inject({
        method: "POST",
        url: "/api/revenuecat/webhook",
        headers: {
          "content-type": "application/json",
          authorization: AUTH,
          "x-revenuecat-webhook-signature": "t=1,v1=deadbeef",
        },
        payload,
      });
      expect(bad.statusCode).toBe(401);
      expect(goldOf(store, buyer.id)).toBe(10);

      const now = Math.floor(Date.now() / 1000);
      const raw = Buffer.from(payload);
      expect(hmacMatches(raw, signWebhookHmac(raw, HMAC, now), HMAC, now * 1000)).toBe(true);
      const good = await app.inject({
        method: "POST",
        url: "/api/revenuecat/webhook",
        headers: {
          "content-type": "application/json",
          authorization: AUTH,
          "x-revenuecat-webhook-signature": signWebhookHmac(raw, HMAC, now),
        },
        payload,
      });
      expect(good.statusCode).toBe(200);
      expect(goldOf(store, buyer.id)).toBe(10 + 100);
    } finally {
      await app.close();
    }
  });
});

describe("native checkout block", () => {
  it("refuses Stripe Checkout from a Capacitor origin and leaves the website shop alone", async () => {
    const store = new Store(":memory:");
    const { app } = await createApp({ store, serveWeb: false });
    try {
      const buyer = await guest(app);
      const native = await app.inject({
        method: "POST",
        url: "/api/shop/checkout",
        headers: { cookie: buyer.cookie, origin: "capacitor://localhost" },
        payload: { lookupKey: "coins_099" },
      });
      expect(native.statusCode).toBe(403);
      expect(native.json().error).toContain("App Store or Google Play");
      const web = await app.inject({
        method: "GET",
        url: "/api/shop",
        headers: { cookie: buyer.cookie, origin: "https://uhohdominoes.com" },
      });
      expect(web.statusCode).toBe(200);
      expect(web.json()).toEqual({ open: false, packs: [] });
      const nativeCatalog = await app.inject({
        method: "GET",
        url: "/api/shop/native",
        headers: { cookie: buyer.cookie, origin: "capacitor://localhost" },
      });
      expect(nativeCatalog.statusCode).toBe(200);
      expect(nativeCatalog.json()).toEqual({ open: false, packs: [], restore: true });
    } finally {
      await app.close();
    }
  });
});
