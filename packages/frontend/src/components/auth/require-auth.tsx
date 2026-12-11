'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { SessionSkeleton } from '@/components/auth/session-gate';
import { Button } from '@/components/ui/button';
import { useSession } from '@/features/auth/hooks';

/**
 * Guards the private pages (documents, chat). Signed-out visitors go to /login and come back
 * after signing in. This is UX only: the API enforces access on every request.
 */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { data: user, isError, refetch, isFetching } = useSession();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (user === null) router.replace(`/login?next=${encodeURIComponent(pathname)}`);
  }, [user, router, pathname]);

  if (isError) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 p-4 text-center">
        <p className="text-sm text-muted-foreground">
          We couldn&apos;t reach the server to check your session.
        </p>
        <Button onClick={() => void refetch()} disabled={isFetching}>
          Try again
        </Button>
      </div>
    );
  }
  if (!user) return <SessionSkeleton />;
  return <>{children}</>;
}
