import { Capacitor } from "@capacitor/core";
import { Haptics, ImpactStyle } from "@capacitor/haptics";

const KEY = "uhoh.haptics";

export function hapticsOn(): boolean {
  if (typeof localStorage === "undefined") return true;
  return localStorage.getItem(KEY) !== "0";
}

export function setHaptics(on: boolean): void {
  localStorage.setItem(KEY, on ? "1" : "0");
}

function nativeShell(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

/** Android and the Fold vibrate. iPhone Safari stays quiet. Native shells use the Taptic / vibrator APIs. */
export function pulse(pattern: readonly number[]): void {
  if (!hapticsOn() || pattern.length === 0) return;
  if (nativeShell()) {
    void nativePulse(pattern);
    return;
  }
  const vibrate = navigator.vibrate?.bind(navigator);
  if (!vibrate) return;
  try {
    vibrate([...pattern]);
  } catch {
    return;
  }
}

/** Light tick when a tile lands. Web keeps the existing silent place. */
export function pulsePlace(): void {
  if (!hapticsOn() || !nativeShell()) return;
  void Haptics.impact({ style: ImpactStyle.Light }).catch(() => undefined);
}

async function nativePulse(pattern: readonly number[]): Promise<void> {
  try {
    const weight = pattern.reduce((sum, step) => sum + step, 0);
    if (weight >= 180) await Haptics.impact({ style: ImpactStyle.Heavy });
    else if (weight >= 60) await Haptics.impact({ style: ImpactStyle.Medium });
    else await Haptics.impact({ style: ImpactStyle.Light });
    if (pattern.length > 2) await Haptics.vibrate({ duration: Math.min(weight, 400) });
  } catch {
    return;
  }
}
