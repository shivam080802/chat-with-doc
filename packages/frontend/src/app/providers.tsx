'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { sessionKey } from '@/features/auth/hooks';
import { ApiError } from '@/lib/api';
import { setSessionExpiredHandler } from '@/lib/auth/session';

function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        // Client errors (4xx) will not fix themselves on retry.
        retry: (failureCount, error) =>
          !(error instanceof ApiError && error.status >= 400 && error.status < 500) &&
          failureCount < 2,
      },
    },
  });
}

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(makeQueryClient);

  // When a refresh fails the session is over: drop cached data and mark the user signed out;
  // the route guard then sends them to /login.
  useEffect(() => {
    setSessionExpiredHandler(() => {
      queryClient.clear();
      queryClient.setQueryData(sessionKey, null);
    });
    return () => setSessionExpiredHandler(null);
  }, [queryClient]);

  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}
