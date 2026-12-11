import type { ReactNode } from 'react';
import { AppHeader } from '@/components/app-shell/app-header';
import { RequireAuth } from '@/components/auth/require-auth';

/** Authenticated shell: everything inside needs a signed-in user. */
export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <RequireAuth>
      <div className="flex min-h-screen flex-col">
        <AppHeader />
        <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col px-4 py-6">{children}</div>
      </div>
    </RequireAuth>
  );
}
