import Link from 'next/link';
import { NavLinks } from '@/components/app-shell/nav-links';
import { UserMenu } from '@/components/app-shell/user-menu';

export function AppHeader() {
  return (
    <header className="sticky top-0 z-10 border-b bg-background/95 backdrop-blur">
      <div className="mx-auto flex h-14 w-full max-w-6xl items-center justify-between gap-4 px-4">
        <div className="flex items-center gap-6">
          <Link href="/documents" className="text-sm font-semibold">
            Chat with your documents
          </Link>
          <NavLinks />
        </div>
        <UserMenu />
      </div>
    </header>
  );
}
