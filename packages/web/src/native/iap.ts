import { Capacitor } from "@capacitor/core";
import { isNativeShell } from "./runtime";

export interface NativePurchase {
  productId: string;
  transactionId: string;
}

let configuredFor: string | null = null;

export function nativeIapApiKey(): string | null {
  if (!isNativeShell()) return null;
  const platform = Capacitor.getPlatform();
  if (platform === "ios") return window.__UHOH__?.revenueCatIosKey?.trim() || null;
  if (platform === "android") return window.__UHOH__?.revenueCatAndroidKey?.trim() || null;
  return null;
}

export function nativeIapReady(): boolean {
  return Boolean(isNativeShell() && window.__UHOH__?.nativeIapOpen && nativeIapApiKey());
}

export async function prepareNativePurchases(userId: string): Promise<boolean> {
  const apiKey = nativeIapApiKey();
  if (!apiKey || !userId) return false;
  const { Purchases } = await import("@revenuecat/purchases-capacitor");
  if (configuredFor !== userId) {
    if (!configuredFor) await Purchases.configure({ apiKey, appUserID: userId });
    else await Purchases.logIn({ appUserID: userId });
    configuredFor = userId;
  }
  return true;
}

export async function buyNativePack(productId: string, userId: string): Promise<NativePurchase | { cancelled: true } | { error: string }> {
  try {
    const ready = await prepareNativePurchases(userId);
    if (!ready) return { error: "Store coming soon" };
    const { Purchases, PRODUCT_CATEGORY } = await import("@revenuecat/purchases-capacitor");
    const { products } = await Purchases.getProducts({
      productIdentifiers: [productId],
      type: PRODUCT_CATEGORY.NON_SUBSCRIPTION,
    });
    const product = products.find((entry) => entry.identifier === productId) ?? products[0];
    if (!product) return { error: "That pack isn't for sale." };
    const result = await Purchases.purchaseStoreProduct({ product });
    const transactionId = result.transaction?.transactionIdentifier ?? "";
    if (!transactionId) return { error: "The purchase could not be checked." };
    return { productId: result.productIdentifier || productId, transactionId };
  } catch (error) {
    if (isCancel(error)) return { cancelled: true };
    return { error: "The store didn't answer." };
  }
}

export async function restoreNativePurchases(userId: string): Promise<{ error?: string }> {
  try {
    const ready = await prepareNativePurchases(userId);
    if (!ready) return { error: "Store coming soon" };
    const { Purchases } = await import("@revenuecat/purchases-capacitor");
    await Purchases.restorePurchases();
    return {};
  } catch {
    return { error: "Purchases could not be restored." };
  }
}

function isCancel(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as { userCancelled?: unknown; code?: unknown };
  return record.userCancelled === true || record.code === "PURCHASE_CANCELLED" || record.code === "1";
}
