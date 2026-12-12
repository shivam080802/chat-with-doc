import type { Request as ExpressRequest, Response as ExpressResponse } from 'express';
import {
  Body,
  Controller,
  Get,
  Middlewares,
  Post,
  Request,
  Response,
  Route,
  Security,
  SuccessResponse,
  Tags,
} from 'tsoa';
import type { ErrorResponse } from '../../lib/api-types.js';
import { getAuth } from '../../middleware/authentication.js';
import { emailIpKey, emailKey, rateLimit } from '../../middleware/rate-limit.js';
import { requireSameOrigin } from '../../middleware/same-origin.js';
import type { AuthService, AuthUser, Session } from './auth.service.js';
import { REFRESH_COOKIE, clearRefreshCookie, setRefreshCookie } from './refresh-cookie.js';

export interface SignupRequest {
  /**
   * @pattern ^[^\s]+@[^\s]+\.[^\s]+$
   * @maxLength 254
   */
  email: string;
  /**
   * @minLength 8
   * @maxLength 128
   */
  password: string;
}

export interface LoginRequest {
  /**
   * @pattern ^[^\s]+@[^\s]+\.[^\s]+$
   * @maxLength 254
   */
  email: string;
  /**
   * @minLength 1
   * @maxLength 128
   */
  password: string;
}

export interface ForgotPasswordRequest {
  /**
   * @pattern ^[^\s]+@[^\s]+\.[^\s]+$
   * @maxLength 254
   */
  email: string;
}

export interface ResetPasswordRequest {
  /**
   * The token from the reset link.
   * @minLength 20
   * @maxLength 200
   */
  token: string;
  /**
   * @minLength 8
   * @maxLength 128
   */
  password: string;
}

/** Returned by signup, login and refresh. The refresh token travels in an httpOnly cookie, never in the body. */
export interface AuthSessionResponse {
  user: AuthUser;
  /** Send as `Authorization: Bearer <accessToken>`. Keep it in memory only. */
  accessToken: string;
  /** Access token lifetime in seconds. */
  expiresIn: number;
}

export interface MeResponse {
  user: AuthUser;
}

const HOUR = 60 * 60 * 1000;
const FIFTEEN_MINUTES = 15 * 60 * 1000;

/** Controllers are the HTTP edge: cookies and status codes here, rules in the service. */
function responseOf(request: ExpressRequest): ExpressResponse {
  if (!request.res) throw new Error('Response object missing on request');
  return request.res;
}

@Route('auth')
@Tags('Auth')
export class AuthController extends Controller {
  constructor(private readonly service: AuthService) {
    super();
  }

  private respondWithSession(request: ExpressRequest, session: Session): AuthSessionResponse {
    setRefreshCookie(responseOf(request), session.refreshToken, session.refreshExpiresAt);
    // Token-bearing responses must never be cached.
    this.setHeader('Cache-Control', 'no-store');
    return { user: session.user, accessToken: session.accessToken, expiresIn: session.expiresIn };
  }

  /** Create an account and sign in. */
  @Post('signup')
  @SuccessResponse(201, 'Account created')
  @Response<ErrorResponse>(409, 'An account with this email already exists')
  @Response<ErrorResponse>(429, 'Too many attempts')
  @Middlewares(rateLimit({ name: 'signup', windowMs: HOUR, limit: 5 }))
  public async signup(
    @Body() body: SignupRequest,
    @Request() request: ExpressRequest,
  ): Promise<AuthSessionResponse> {
    const session = await this.service.signup(body);
    this.setStatus(201);
    return this.respondWithSession(request, session);
  }

  /** Sign in with email and password. */
  @Post('login')
  @Response<ErrorResponse>(401, 'Incorrect email or password')
  @Response<ErrorResponse>(429, 'Too many attempts')
  @Middlewares(
    // Failed attempts only, so signing in normally never counts. Per email + IP is tight; the
    // per-email ceiling is looser, so a stranger cannot lock someone out with five requests.
    rateLimit({
      name: 'login-ip',
      windowMs: FIFTEEN_MINUTES,
      limit: 10,
      skipSuccessfulRequests: true,
    }),
    rateLimit({
      name: 'login-email-ip',
      windowMs: FIFTEEN_MINUTES,
      limit: 5,
      key: emailIpKey,
      skipSuccessfulRequests: true,
    }),
    rateLimit({
      name: 'login-email',
      windowMs: FIFTEEN_MINUTES,
      limit: 30,
      key: emailKey,
      skipSuccessfulRequests: true,
    }),
  )
  public async login(
    @Body() body: LoginRequest,
    @Request() request: ExpressRequest,
  ): Promise<AuthSessionResponse> {
    return this.respondWithSession(request, await this.service.login(body));
  }

  /**
   * Exchange the refresh cookie for a new access token. The refresh token rotates: the
   * response sets a new cookie and the old one stops working.
   */
  @Post('refresh')
  @Response<ErrorResponse>(401, 'No valid session')
  @Response<ErrorResponse>(403, 'Origin not allowed')
  @Middlewares(requireSameOrigin, rateLimit({ name: 'refresh', windowMs: 60_000, limit: 30 }))
  public async refresh(@Request() request: ExpressRequest): Promise<AuthSessionResponse> {
    try {
      const session = await this.service.refresh(readRefreshCookie(request));
      return this.respondWithSession(request, session);
    } catch (err) {
      // A dead session should not keep sending a dead cookie.
      if (isUnauthorized(err)) {
        clearRefreshCookie(responseOf(request));
      }
      throw err;
    }
  }

  /** Revoke this session's refresh token and clear the cookie. Always succeeds. */
  @Post('logout')
  @SuccessResponse(204, 'Signed out')
  @Response<ErrorResponse>(403, 'Origin not allowed')
  @Middlewares(requireSameOrigin, rateLimit({ name: 'logout', windowMs: 60_000, limit: 30 }))
  public async logout(@Request() request: ExpressRequest): Promise<void> {
    await this.service.logout(readRefreshCookie(request));
    clearRefreshCookie(responseOf(request));
    this.setStatus(204);
  }

  /** The signed-in user. */
  @Get('me')
  @Security('bearer')
  @Response<ErrorResponse>(401, 'Missing, invalid or expired access token')
  public async me(@Request() request: ExpressRequest): Promise<MeResponse> {
    return { user: await this.service.me(getAuth(request).userId) };
  }

  /** Email a single-use reset link. Always answers 202, whether or not the email has an account. */
  @Post('forgot-password')
  @SuccessResponse(202, 'If the account exists, an email is on its way')
  @Response<ErrorResponse>(429, 'Too many attempts')
  @Middlewares(
    rateLimit({ name: 'forgot-ip', windowMs: HOUR, limit: 5 }),
    rateLimit({ name: 'forgot-email', windowMs: HOUR, limit: 3, key: emailKey }),
  )
  public async forgotPassword(@Body() body: ForgotPasswordRequest): Promise<void> {
    await this.service.forgotPassword(body.email);
    this.setStatus(202);
  }

  /** Set a new password with a reset token. Signs out every session of the account. */
  @Post('reset-password')
  @SuccessResponse(204, 'Password updated')
  @Response<ErrorResponse>(400, 'The reset link is invalid or has expired')
  @Response<ErrorResponse>(429, 'Too many attempts')
  @Middlewares(rateLimit({ name: 'reset', windowMs: HOUR, limit: 10 }))
  public async resetPassword(@Body() body: ResetPasswordRequest): Promise<void> {
    await this.service.resetPassword(body);
    this.setStatus(204);
  }
}

function readRefreshCookie(request: ExpressRequest): string | undefined {
  const value = (request.cookies as Record<string, unknown> | undefined)?.[REFRESH_COOKIE];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function isUnauthorized(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { status?: unknown }).status === 401;
}
