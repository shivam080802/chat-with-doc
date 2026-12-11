import type { ReactNode } from 'react';

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-muted/30 p-4">
      <div className="w-full max-w-sm space-y-6">
        <p className="text-center text-sm font-medium text-muted-foreground">
          Chat with your documents
        </p>
        {children}
      </div>
    </main>
  );
}
