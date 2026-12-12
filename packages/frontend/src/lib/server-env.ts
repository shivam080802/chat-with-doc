/**
 * Server-only settings, read by route handlers (never by client components: these values are
 * not `NEXT_PUBLIC_*`, so they are never sent to the browser). Keep in sync with /.env.example.
 */
export const serverEnv = {
  /** Shared with the API: lets `/auth/*` forwarding pass the real client IP for rate limits. */
  authProxySecret: process.env.AUTH_PROXY_SECRET,
} as const;
