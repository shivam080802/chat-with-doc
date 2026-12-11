import { Skeleton } from '@/components/ui/skeleton';

/** Shown while the session is being resolved, so protected content never flashes. */
export function SessionSkeleton() {
  return (
    <div className="flex min-h-screen items-center justify-center p-4" role="status">
      <span className="sr-only">Loading…</span>
      <div className="w-full max-w-sm space-y-4">
        <Skeleton className="mx-auto h-4 w-40" />
        <Skeleton className="h-48 w-full" />
      </div>
    </div>
  );
}
