import { createHmac, timingSafeEqual } from "node:crypto";
import { TEST_BONES, TEST_GOLD } from "@uhoh/rules";
import type { Store } from "./db.js";
import {
  COIN_PACKS,
  STORE_COMING_SOON,
  iapProductId,
  packByProductId,
  type CoinPack,
} from "./coins.js";

export const IAP_WEBHOOK_PATH = "/api/revenuecat/webhook";

/** Consumable Gold Bones. RevenueCat cannot credit a game ledger by itself. */
export const IAP_GRANT_EVENTS = ["NON_RENEWING_PURCHASE", "INITIAL_PURCHASE"] as const;

export interface NativePack {
  lookupKey: string;
  productId: string;
  cents: number;
  coins: number;
  name: string;
}

export interface NativeCatalog {
  open: boolean;
  packs: NativePack[];
  restore: true;
}

export interface VerifiedIapPurchase {
  transactionId: string;
  productId: string;
  store: string;
}

/**
 * Looks up a purchase on RevenueCat. Tests pass a fake.
 * The client never names the coin count. The server maps the product id.
 */
export interface IapVerifier {
  findPurchase(userId: string, transactionId: string, productId: string): Promise<VerifiedIapPurchase | null>;
  listPurchases(userId: string): Promise<VerifiedIapPurchase[]>;
}

export interface NativeShopStatus {
  open: boolean;
  reason?: NativeCloseReason;
  iosKey: "missing" | "set";
  androidKey: "missing" | "set";
  secretKeyBytes: number;
  webhookAuthBytes: number;
}

export type NativeCloseReason =
  | "no_sdk_key"
  | "no_secret_key"
  | "no_webhook_auth"
  | "webhook_auth_short";

export interface IapFulfillResult {
  ok: true;
  goldBones: number;
  granted: number;
}

export interface IapFulfillError {
  ok: false;
  error: string;
  status: number;
}

export interface WebhookResult {
  status: number;
  body: { received?: true; error?: string };
}

const WEBHOOK_AUTH_MIN_BYTES = 16;
const HMAC_MAX_SKEW_SEC = 5 * 60;

export function nativePacks(): NativePack[] {
  return COIN_PACKS.map((pack) => ({
    lookupKey: pack.lookupKey,
    productId: iapProductId(pack.lookupKey),
    cents: pack.cents,
    coins: pack.coins,
    name: pack.name,
  }));
}

export function iapFromEnv(
  store: Store,
  env: {
    iosKey?: string | null;
    androidKey?: string | null;
    secretKey?: string | null;
    webhookAuth?: string | null;
    webhookSigningSecret?: string | null;
  },
  verifierFactory: (secretKey: string) => IapVerifier = liveRevenueCat,
): NativeShop {
  const iosKey = unwrapEnv(env.iosKey);
  const androidKey = unwrapEnv(env.androidKey);
  const secretKey = unwrapEnv(env.secretKey);
  const webhookAuth = unwrapEnv(env.webhookAuth);
  const signingSecret = unwrapEnv(env.webhookSigningSecret);
  console.info(
    `Native store boot: iosKey=${iosKey ? "set" : "missing"} androidKey=${androidKey ? "set" : "missing"} secretKeyBytes=${secretKey.length} webhookAuthBytes=${webhookAuth.length}`,
  );

  const shop = new NativeShop(store, null, null, signingSecret || null);
  shop.noteKeys(iosKey, androidKey, secretKey.length, webhookAuth.length);

  if (!iosKey && !androidKey) {
    shop.close("no_sdk_key");
    return shop;
  }
  if (!secretKey) {
    shop.close("no_secret_key");
    return shop;
  }
  if (!webhookAuth) {
    shop.close("no_webhook_auth");
    return shop;
  }
  if (webhookAuth.length < WEBHOOK_AUTH_MIN_BYTES) {
    shop.close("webhook_auth_short");
    return shop;
  }

  shop.openWith(verifierFactory(secretKey), webhookAuth, signingSecret || null);
  console.info("Native store open");
  return shop;
}

export function liveRevenueCat(secretKey: string): IapVerifier {
  return {
    async findPurchase(userId, transactionId, productId) {
      const purchases = await fetchSubscriberPurchases(secretKey, userId);
      return (
        purchases.find(
          (row) => row.transactionId === transactionId && (!productId || row.productId === productId),
        ) ?? null
      );
    },
    async listPurchases(userId) {
      return fetchSubscriberPurchases(secretKey, userId);
    },
  };
}

export class NativeShop {
  private ready = false;
  private reason: NativeCloseReason | undefined;
  private iosKey: NativeShopStatus["iosKey"] = "missing";
  private androidKey: NativeShopStatus["androidKey"] = "missing";
  private secretKeyBytes = 0;
  private webhookAuthBytes = 0;

  constructor(
    private readonly store: Store,
    private verifier: IapVerifier | null,
    private webhookAuth: string | null,
    private signingSecret: string | null = null,
  ) {}

  get open(): boolean {
    return this.ready;
  }

  noteKeys(
    iosKey: string,
    androidKey: string,
    secretKeyBytes: number,
    webhookAuthBytes: number,
  ): void {
    this.iosKey = iosKey ? "set" : "missing";
    this.androidKey = androidKey ? "set" : "missing";
    this.secretKeyBytes = secretKeyBytes;
    this.webhookAuthBytes = webhookAuthBytes;
  }

  close(reason: NativeCloseReason): void {
    this.ready = false;
    this.reason = reason;
    this.verifier = null;
    this.webhookAuth = null;
    console.warn(`Native store closed: ${reason}`);
  }

  openWith(verifier: IapVerifier, webhookAuth: string, signingSecret: string | null): void {
    this.verifier = verifier;
    this.webhookAuth = webhookAuth;
    this.signingSecret = signingSecret;
    this.ready = true;
    this.reason = undefined;
  }

  statusReport(): NativeShopStatus {
    const body: NativeShopStatus = {
      open: this.ready,
      iosKey: this.iosKey,
      androidKey: this.androidKey,
      secretKeyBytes: this.secretKeyBytes,
      webhookAuthBytes: this.webhookAuthBytes,
    };
    if (!this.ready && this.reason) body.reason = this.reason;
    return body;
  }

  catalog(): NativeCatalog {
    if (!this.ready) return { open: false, packs: [], restore: true };
    return { open: true, packs: nativePacks(), restore: true };
  }

  /**
   * Credit Gold Bones after RevenueCat confirms the store transaction.
   * A second call with the same transaction id grants nothing.
   */
  async fulfill(
    userId: string,
    productId: string,
    transactionId: string,
  ): Promise<IapFulfillResult | IapFulfillError> {
    if (!this.ready || !this.verifier) return { ok: false, error: STORE_COMING_SOON, status: 503 };
    const user = this.store.user(userId);
    if (!user || user.is_bot === 1) {
      return { ok: false, error: "Sign in or continue as a guest, then buy Gold Bones.", status: 401 };
    }
    const pack = packByProductId(productId);
    if (!pack) return { ok: false, error: "That pack isn't for sale.", status: 400 };
    if (!transactionId || transactionId.length < 4 || transactionId.length > 200) {
      return { ok: false, error: "The purchase could not be checked.", status: 400 };
    }
    let verified: VerifiedIapPurchase | null;
    try {
      verified = await this.verifier.findPurchase(userId, transactionId, pack.lookupKey);
    } catch (error) {
      console.warn(`Native purchase lookup failed. ${safeReason(error)}`);
      return { ok: false, error: STORE_COMING_SOON, status: 503 };
    }
    if (!verified || verified.productId !== pack.lookupKey) {
      return { ok: false, error: "The purchase could not be checked.", status: 400 };
    }
    const granted = this.grant({
      eventId: `client:${verified.transactionId}`,
      eventType: "CLIENT_FULFILL",
      transactionId: verified.transactionId,
      userId,
      pack,
      store: verified.store || "unknown",
    });
    return { ok: true, goldBones: goldOf(this.store, userId), granted };
  }

  async restore(userId: string): Promise<IapFulfillResult | IapFulfillError> {
    if (!this.ready || !this.verifier) return { ok: false, error: STORE_COMING_SOON, status: 503 };
    const user = this.store.user(userId);
    if (!user || user.is_bot === 1) {
      return { ok: false, error: "Sign in or continue as a guest, then buy Gold Bones.", status: 401 };
    }
    let purchases: VerifiedIapPurchase[];
    try {
      purchases = await this.verifier.listPurchases(userId);
    } catch (error) {
      console.warn(`Native restore lookup failed. ${safeReason(error)}`);
      return { ok: false, error: STORE_COMING_SOON, status: 503 };
    }
    let granted = 0;
    for (const purchase of purchases) {
      const pack = packByProductId(purchase.productId);
      if (!pack) continue;
      granted += this.grant({
        eventId: `restore:${purchase.transactionId}`,
        eventType: "RESTORE",
        transactionId: purchase.transactionId,
        userId,
        pack,
        store: purchase.store || "unknown",
      });
    }
    return { ok: true, goldBones: goldOf(this.store, userId), granted };
  }

  receive(
    raw: Buffer,
    authorization: string | undefined,
    signature: string | undefined,
    nowMs = Date.now(),
  ): WebhookResult {
    if (!this.webhookAuth) return { status: 503, body: { error: STORE_COMING_SOON } };
    if (!authorizationMatches(authorization, this.webhookAuth)) {
      return { status: 401, body: { error: "The signature did not match." } };
    }
    if (this.signingSecret) {
      if (!hmacMatches(raw, signature, this.signingSecret, nowMs)) {
        return { status: 401, body: { error: "The signature did not match." } };
      }
    }
    let payload: unknown;
    try {
      payload = JSON.parse(raw.toString("utf8")) as unknown;
    } catch {
      return { status: 400, body: { error: "That message could not be read." } };
    }
    const event = eventOf(payload);
    if (!event) return { status: 400, body: { error: "That message could not be read." } };
    if (event.type === "TEST") return { status: 200, body: { received: true } };
    if (!isGrantEvent(event.type)) {
      this.rememberEvent(event.id, event.type, event.transactionId);
      return { status: 200, body: { received: true } };
    }
    try {
      this.grantFromWebhook(event);
    } catch (error) {
      console.warn(`A native store event could not be recorded. ${event.id}. ${safeReason(error)}`);
      return { status: 500, body: { error: "The payment could not be recorded." } };
    }
    return { status: 200, body: { received: true } };
  }

  private grantFromWebhook(event: RevenueCatEvent): void {
    const pack = packByProductId(event.productId);
    const user = event.appUserId ? this.store.user(event.appUserId) : null;
    const canGrant = Boolean(pack && user && user.is_bot !== 1 && event.transactionId && event.id);
    if (!canGrant || !pack || !user) {
      this.rememberEvent(event.id, event.type, event.transactionId);
      return;
    }
    this.grant({
      eventId: event.id,
      eventType: event.type,
      transactionId: event.transactionId,
      userId: user.id,
      pack,
      store: event.store || "unknown",
    });
  }

  /** Returns coins granted this call. Zero means the transaction was already credited. */
  private grant(input: {
    eventId: string;
    eventType: string;
    transactionId: string;
    userId: string;
    pack: CoinPack;
    store: string;
  }): number {
    const db = this.store.db;
    const now = new Date().toISOString();
    db.exec("BEGIN IMMEDIATE");
    try {
      const seenEvent = db.prepare(`SELECT event_id FROM iap_events WHERE event_id = ?`).get(input.eventId) as
        | { event_id: string }
        | undefined;
      const seenTx = db.prepare(`SELECT transaction_id FROM iap_purchases WHERE transaction_id = ?`).get(input.transactionId) as
        | { transaction_id: string }
        | undefined;
      if (seenTx) {
        if (!seenEvent) {
          db.prepare(`INSERT INTO iap_events (event_id, event_type, transaction_id, created_at) VALUES (?, ?, ?, ?)`).run(
            input.eventId,
            input.eventType,
            input.transactionId,
            now,
          );
        }
        db.exec("COMMIT");
        return 0;
      }
      const existing = db.prepare(`SELECT gold_bones FROM wallets WHERE user_id = ?`).get(input.userId) as
        | { gold_bones: number }
        | undefined;
      if (!existing) {
        db.prepare(
          `INSERT INTO wallets (user_id, bones, gold_bones, created_at, earned_today) VALUES (?, ?, ?, ?, 0)`,
        ).run(input.userId, TEST_BONES, TEST_GOLD + input.pack.coins, now);
      } else {
        db.prepare(`UPDATE wallets SET gold_bones = gold_bones + ? WHERE user_id = ?`).run(input.pack.coins, input.userId);
      }
      db.prepare(
        `INSERT INTO iap_purchases (transaction_id, event_id, user_id, product_id, lookup_key, coins, store, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        input.transactionId,
        input.eventId,
        input.userId,
        input.pack.lookupKey,
        input.pack.lookupKey,
        input.pack.coins,
        input.store,
        now,
      );
      if (!seenEvent) {
        db.prepare(`INSERT INTO iap_events (event_id, event_type, transaction_id, created_at) VALUES (?, ?, ?, ?)`).run(
          input.eventId,
          input.eventType,
          input.transactionId,
          now,
        );
      }
      db.exec("COMMIT");
      return input.pack.coins;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  private rememberEvent(eventId: string, eventType: string, transactionId: string | null): void {
    if (!eventId) return;
    const db = this.store.db;
    const seen = db.prepare(`SELECT event_id FROM iap_events WHERE event_id = ?`).get(eventId) as
      | { event_id: string }
      | undefined;
    if (seen) return;
    db.prepare(`INSERT INTO iap_events (event_id, event_type, transaction_id, created_at) VALUES (?, ?, ?, ?)`).run(
      eventId,
      eventType,
      transactionId,
      new Date().toISOString(),
    );
  }
}

interface RevenueCatEvent {
  id: string;
  type: string;
  appUserId: string;
  productId: string;
  transactionId: string;
  store: string;
}

function eventOf(payload: unknown): RevenueCatEvent | null {
  if (!payload || typeof payload !== "object") return null;
  const root = payload as { event?: unknown };
  const event = (root.event && typeof root.event === "object" ? root.event : payload) as Record<string, unknown>;
  const id = stringField(event.id);
  const type = stringField(event.type);
  if (!id || !type) return null;
  return {
    id,
    type,
    appUserId: stringField(event.app_user_id) || stringField(event.original_app_user_id),
    productId: stringField(event.product_id),
    transactionId: stringField(event.transaction_id) || stringField(event.original_transaction_id),
    store: stringField(event.store),
  };
}

function isGrantEvent(type: string): boolean {
  return (IAP_GRANT_EVENTS as readonly string[]).includes(type);
}

function stringField(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function authorizationMatches(header: string | undefined, expected: string): boolean {
  if (!header) return false;
  const got = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : header;
  return safeEqual(got, expected) || safeEqual(header, expected);
}

export function hmacMatches(
  raw: Buffer,
  header: string | undefined,
  secret: string,
  nowMs = Date.now(),
): boolean {
  if (!header) return false;
  const parts = Object.fromEntries(
    header.split(",").map((part) => {
      const eq = part.indexOf("=");
      if (eq === -1) return ["", ""];
      return [part.slice(0, eq).trim(), part.slice(eq + 1).trim()];
    }),
  ) as { t?: string; v1?: string };
  const timestamp = Number(parts.t);
  const signature = parts.v1 ?? "";
  if (!Number.isFinite(timestamp) || !signature) return false;
  if (Math.abs(nowMs / 1000 - timestamp) > HMAC_MAX_SKEW_SEC) return false;
  const expected = createHmac("sha256", secret).update(`${timestamp}.`).update(raw).digest("hex");
  return safeEqual(signature, expected);
}

export function signWebhookHmac(raw: Buffer, secret: string, timestamp: number): string {
  const v1 = createHmac("sha256", secret).update(`${timestamp}.`).update(raw).digest("hex");
  return `t=${timestamp},v1=${v1}`;
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

async function fetchSubscriberPurchases(secretKey: string, userId: string): Promise<VerifiedIapPurchase[]> {
  const response = await fetch(`https://api.revenuecat.com/v1/subscribers/${encodeURIComponent(userId)}`, {
    headers: { Authorization: `Bearer ${secretKey}`, Accept: "application/json" },
  });
  if (response.status === 404) return [];
  if (!response.ok) throw new Error(`RevenueCat subscriber read failed (${response.status}).`);
  const body = (await response.json()) as {
    subscriber?: { non_subscriptions?: Record<string, Array<Record<string, unknown>>> };
  };
  const groups = body.subscriber?.non_subscriptions ?? {};
  const purchases: VerifiedIapPurchase[] = [];
  for (const [productId, rows] of Object.entries(groups)) {
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      const transactionId =
        stringField(row.store_transaction_id) || stringField(row.id) || stringField(row.transaction_id);
      if (!transactionId) continue;
      purchases.push({
        transactionId,
        productId,
        store: stringField(row.store) || "unknown",
      });
    }
  }
  return purchases;
}

function goldOf(store: Store, userId: string): number {
  const row = store.db.prepare(`SELECT gold_bones FROM wallets WHERE user_id = ?`).get(userId) as
    | { gold_bones: number }
    | undefined;
  return row?.gold_bones ?? 0;
}

function unwrapEnv(value: string | null | undefined): string {
  let text = value?.trim() ?? "";
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
    text = text.slice(1, -1).trim();
  }
  return text;
}

function safeReason(error: unknown): string {
  const message = error instanceof Error ? error.message : "unknown error";
  return message.replace(/sk_[A-Za-z0-9]+/g, "sk_redacted").replace(/Bearer\s+\S+/g, "Bearer redacted");
}
