/** Error body shared by every route. Used in `@Response` annotations so the OpenAPI spec documents it. */
export interface ErrorResponse {
  error: { code: string; message: string; details?: unknown };
}
