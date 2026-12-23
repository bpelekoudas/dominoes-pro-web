/// <reference types="vite/client" />

interface UhOhConfig {
  showScoreMath?: boolean;
  publicUrl?: string;
  googleClientId?: string | null;
  appleClientId?: string | null;
  appleNativeEnabled?: boolean;
  googleIosClientId?: string | null;
  revenueCatIosKey?: string | null;
  revenueCatAndroidKey?: string | null;
  nativeIapOpen?: boolean;
}

interface Window {
  __UHOH__?: UhOhConfig;
}
