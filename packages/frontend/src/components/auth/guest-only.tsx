'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { SessionSkeleton } from '@/components/auth/session-gate';
import { useSession } from '@/features/auth/hooks';
import { safeNext } from '@/features/auth/redirect';

/**
 * Wraps login, signup and forgot-password. Signed-in users are sent on to where they were
 * going (`?next=`) or the documents page. This also performs the redirect right after a
 * successful sign-in, because signing in puts the user into the session query.
 */
export function GuestOnly({ children }: { children: ReactNode }) {
  const { data: user } = useSession();
  const router = useRouter();
  const next = safeNext(useSearchParams().get('next'));

  useEffect(() => {
    if (user) router.replace(next);
  }, [user, router, next]);

  // Render nothing until the session is known to be absent (also avoids a login-form flash).
  if (user !== null) return <SessionSkeleton />;
  return <>{children}</>;
}
