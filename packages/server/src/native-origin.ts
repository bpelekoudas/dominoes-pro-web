/** Origins of the Capacitor iOS and Android shells. */
export const NATIVE_SHELL_ORIGINS = [
  "capacitor://localhost",
  "ionic://localhost",
  "https://localhost",
  "http://localhost",
] as const;

export function nativeShellOrigin(origin: string | string[] | undefined): boolean {
  if (!origin || Array.isArray(origin)) return false;
  return (NATIVE_SHELL_ORIGINS as readonly string[]).includes(origin);
}

export function nativeCorsHeaders(origin: string): Record<string, string> {
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-credentials": "true",
    "access-control-allow-headers": "content-type, accept, authorization, x-ops-secret",
    "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
    "access-control-max-age": "86400",
    vary: "Origin",
  };
}
