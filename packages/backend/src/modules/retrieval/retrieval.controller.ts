import type { Request as ExpressRequest } from 'express';
import {
  Body,
  Controller,
  Middlewares,
  Post,
  Request,
  Response,
  Route,
  Security,
  Tags,
} from 'tsoa';
import type { ErrorResponse } from '../../lib/api-types.js';
import { getAuth } from '../../middleware/authentication.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import type { RetrievalResult, RetrievalService } from './retrieval.service.js';

export interface SearchRequest {
  /**
   * The question, in plain language.
   * @minLength 1
   * @maxLength 2000
   */
  query: string;
  /**
   * Search only these documents (ids of the user's documents). Omit to search all of them.
   * @maxItems 50
   */
  documentIds?: string[];
  /**
   * How many ranked chunks to return.
   * @isInt
   * @minimum 1
   * @maximum 20
   */
  topK?: number;
  /** Also return the versioned LLM messages built from the context. */
  includePrompt?: boolean;
}

@Route('retrieval')
@Tags('Retrieval')
@Security('bearer')
@Response<ErrorResponse>(401, 'Not signed in')
export class RetrievalController extends Controller {
  constructor(private readonly retrieval: RetrievalService) {
    super();
  }

  /**
   * Hybrid retrieval over the user's current document versions: keyword and vector search in
   * parallel, fused, reranked, de-duplicated and assembled into a token-bounded context with
   * numbered sources. `sufficient: false` means the documents do not support an answer.
   */
  @Post('search')
  @Middlewares(rateLimit({ name: 'retrieval', windowMs: 60_000, limit: 60 }))
  @Response<ErrorResponse>(400, 'Invalid query or document ids')
  @Response<ErrorResponse>(429, 'Too many searches')
  public async search(
    @Request() request: ExpressRequest,
    @Body() body: SearchRequest,
  ): Promise<RetrievalResult> {
    const { userId } = getAuth(request);
    return this.retrieval.search({ userId, ...body });
  }
}
