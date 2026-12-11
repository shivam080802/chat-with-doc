import { Suspense, type ReactNode } from 'react';
import { GuestOnly } from '@/components/auth/guest-only';
import { SessionSkeleton } from '@/components/auth/session-gate';

/** Public pages for signed-out visitors: login, signup, forgot password. */
export default function GuestLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<SessionSkeleton />}>
      <GuestOnly>{children}</GuestOnly>
    </Suspense>
  );
}
