'use client';

import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { authApi } from '@/features/auth/api';
import { ApiError } from '@/lib/api';
import { applySession, forgetSession, refreshSession } from '@/lib/auth/session';
import { hasSessionHint, tokenStore } from '@/lib/auth/token-store';
import type { AuthSession, User } from '@/lib/types';

export const sessionKey = ['session'] as const;

const isUnauthorized = (error: unknown) => error instanceof ApiError && error.status === 401;

/**
 * The signed-in user: `undefined` while resolving, `null` when signed out.
 * After a reload the token is gone, so a returning browser (hint set) restores it through
 * the refresh cookie first. Only network/server failures surface as `error`.
 */
export function useSession() {
  return useQuery<User | null>({
    queryKey: sessionKey,
    queryFn: async () => {
      try {
        if (!tokenStore.get()) {
          if (!hasSessionHint()) return null;
          return (await refreshSession()).user;
        }
        return await authApi.me();
      } catch (error) {
        if (isUnauthorized(error) || (error instanceof ApiError && error.status === 403)) {
          forgetSession();
          return null;
        }
        throw error;
      }
    },
    staleTime: 5 * 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

function establish(queryClient: QueryClient, session: AuthSession): void {
  applySession(session);
  queryClient.setQueryData(sessionKey, session.user);
}

export function useLogin() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: authApi.login,
    onSuccess: (session) => establish(queryClient, session),
  });
}

export function useSignup() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: authApi.signup,
    onSuccess: (session) => establish(queryClient, session),
  });
}

/** Ends the session here even if the server call fails: the user asked to be signed out. */
export function useLogout() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => authApi.logout().catch(() => undefined),
    onSettled: () => {
      forgetSession();
      // Drop everything cached for this user, then mark the session as signed out.
      queryClient.clear();
      queryClient.setQueryData(sessionKey, null);
    },
  });
}

export function useForgotPassword() {
  return useMutation({ mutationFn: authApi.forgotPassword });
}

export function useResetPassword() {
  return useMutation({ mutationFn: authApi.resetPassword });
}
