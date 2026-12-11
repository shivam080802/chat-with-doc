import type { ReactNode } from 'react';
import { AppHeader } from '@/components/app-shell/app-header';

/** Authenticated shell. Phase 1 adds the session check that guards everything inside. */
export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col">
      <AppHeader />
      <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col px-4 py-6">{children}</div>
    </div>
  );
}
