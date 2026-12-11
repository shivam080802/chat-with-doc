/**
 * The ONLY place the frontend reads process.env. Only NEXT_PUBLIC_* values may
 * reach the browser, so never put a secret here. Keep in sync with /.env.example.
 */
export const env = {
  apiUrl: process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000',
} as const;
