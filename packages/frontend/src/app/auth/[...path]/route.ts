import { env } from '@/lib/env';
import { serverEnv } from '@/lib/server-env';

/**
 * Same-origin entry for the API's `/auth/*` endpoints (signup, login, refresh, logout,
 * forgot/reset password).
 *
 * The refresh token is an httpOnly `SameSite=Strict` cookie. When the web app and the API live
 * on different sites (e.g. two `*.onrender.com` hosts, which browsers treat as unrelated sites),
 * the browser drops that cookie. Calling auth through this route makes it a first-party
 * cookie of the web app on any hosting. The API keeps setting `Path=/auth`, which is also this
 * route's path, so nothing about the cookie changes.
 *
 * Only auth goes through here: every other call uses the bearer token and goes straight to the
 * API, so streamed answers and uploads never pass through this server. The API still enforces
 * everything (Origin check, rate limits, validation); this is a transparent forwarder.
 */

// Small JSON bodies only (credentials, emails); the API's own limit is 1 MB.
const MAX_BODY_BYTES = 64 * 1024;
const TIMEOUT_MS = 30_000;

/** What the API needs from the browser's request. Nothing else is forwarded. */
const REQUEST_HEADERS = [
  'accept',
  'authorization',
  'content-type',
  'cookie',
  'origin',
  'user-agent',
  'x-request-id',
];

/**
 * The browser's IP as set by the edge in front of this server (Cloudflare on Render), which
 * overwrites any value a client sends. Absent locally, where the API sees the client directly.
 */
function clientIp(request: Request): string | null {
  return (
    request.headers.get('cf-connecting-ip')?.trim() ||
    request.headers.get('true-client-ip')?.trim() ||
    null
  );
}

/** What the browser needs from the API's response (cookies are copied separately). */
const RESPONSE_HEADERS = [
  'cache-control',
  'content-type',
  'ratelimit',
  'ratelimit-policy',
  'retry-after',
  'x-request-id',
];

function failure(status: number, code: string, message: string): Response {
  return Response.json({ error: { code, message } }, { status });
}

async function forward(
  request: Request,
  { params }: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  const { path } = await params;
  const search = new URL(request.url).search;
  const target = new URL(`/auth/${path.map(encodeURIComponent).join('/')}${search}`, env.apiUrl);

  const headers = new Headers();
  for (const name of REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  // Without this every user would share this server's IP in the API's per-IP limits. The API
  // trusts the IP only together with the shared secret.
  const ip = clientIp(request);
  if (ip && serverEnv.authProxySecret) {
    headers.set('x-auth-proxy-client-ip', ip);
    headers.set('x-auth-proxy-secret', serverEnv.authProxySecret);
  }

  let body: ArrayBuffer | undefined;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    body = await request.arrayBuffer();
    if (body.byteLength > MAX_BODY_BYTES) {
      return failure(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large');
    }
  }

  let upstream: Response;
  try {
    upstream = await fetch(target, {
      method: request.method,
      headers,
      body,
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return failure(
      502,
      'API_UNAVAILABLE',
      'The service is not reachable right now. Please try again in a moment.',
    );
  }

  const out = new Headers();
  for (const name of RESPONSE_HEADERS) {
    const value = upstream.headers.get(name);
    if (value) out.set(name, value);
  }
  // Each Set-Cookie stays a separate header (they cannot be comma-joined).
  for (const cookie of upstream.headers.getSetCookie()) out.append('set-cookie', cookie);

  return new Response(upstream.body, { status: upstream.status, headers: out });
}

export { forward as GET, forward as POST };
