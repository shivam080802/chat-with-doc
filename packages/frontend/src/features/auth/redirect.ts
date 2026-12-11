/** Where to go after sign-in: the `next` param if it is an in-app path, else the documents page. */
export function safeNext(next: string | null | undefined, fallback = '/documents'): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.includes('\\')) {
    return fallback;
  }
  return next;
}
