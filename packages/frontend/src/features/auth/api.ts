import { api } from '@/lib/api';
import { authHttp } from '@/lib/api/http';
import type { AuthSession, User } from '@/lib/types';

export interface Credentials {
  email: string;
  password: string;
}

/** Auth endpoints. Login, signup, logout and password reset bypass the token interceptors. */
export const authApi = {
  signup: (body: Credentials) =>
    authHttp.post<AuthSession>('/auth/signup', body).then((res) => res.data),

  login: (body: Credentials) =>
    authHttp.post<AuthSession>('/auth/login', body).then((res) => res.data),

  logout: () => authHttp.post<void>('/auth/logout').then(() => undefined),

  me: () => api.get<{ user: User }>('/auth/me').then((res) => res.data.user),

  forgotPassword: (email: string) =>
    authHttp.post<void>('/auth/forgot-password', { email }).then(() => undefined),

  resetPassword: (body: { token: string; password: string }) =>
    authHttp.post<void>('/auth/reset-password', body).then(() => undefined),
};
