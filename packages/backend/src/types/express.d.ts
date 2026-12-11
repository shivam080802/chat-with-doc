import type { ControllerContainer } from '../ioc.js';

export interface AuthContext {
  userId: string;
}

declare global {
  namespace Express {
    interface Request {
      /** Request id (from a valid `x-request-id` header or generated). */
      id: string;
      /** Set by `expressAuthentication` from the verified access token. The only source of `userId`. */
      auth?: AuthContext;
      /** Builds tsoa controllers with their services; attached by `createApp`. */
      container?: ControllerContainer;
    }
  }
}
