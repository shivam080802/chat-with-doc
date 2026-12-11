import type { Request as ExpressRequest } from 'express';
import {
  Controller,
  FormField,
  Get,
  Path,
  Post,
  Query,
  Request,
  Response,
  Route,
  Security,
  SuccessResponse,
  Tags,
  UploadedFile,
} from 'tsoa';
import type { ErrorResponse } from '../../lib/api-types.js';
import { ValidationError } from '../../lib/errors.js';
import { getAuth } from '../../middleware/authentication.js';
import {
  SIGNED_URL_SECONDS,
  type ChunkPageDto,
  type DocumentDetailDto,
  type DocumentDto,
  type DocumentsService,
} from './documents.service.js';
import type { StoredUpload } from './upload-storage.js';

export interface FileUrlResponse {
  url: string;
  expiresInSeconds: number;
}

@Route('documents')
@Tags('Documents')
@Security('bearer')
@Response<ErrorResponse>(401, 'Not signed in')
export class DocumentsController extends Controller {
  constructor(private readonly documents: DocumentsService) {
    super();
  }

  /**
   * Uploads a document (PDF, DOCX, XLSX, CSV, Markdown or text). The file is stored and queued
   * for processing; poll the document until its latest version is `ready` or `failed`.
   * @param file The document, as multipart field `file`.
   * @param title Optional display title (defaults to the file name).
   */
  @Post()
  @SuccessResponse(202, 'Stored and queued for processing')
  @Response<ErrorResponse>(400, 'Missing or empty file, or invalid title')
  @Response<ErrorResponse>(403, 'Document or storage quota reached')
  @Response<ErrorResponse>(409, 'The same file was already uploaded (details.documentId)')
  @Response<ErrorResponse>(413, 'File too large')
  @Response<ErrorResponse>(415, 'Unsupported type, or content does not match the extension')
  @Response<ErrorResponse>(429, 'Too many uploads or too many files processing')
  public async upload(
    @Request() request: ExpressRequest,
    @UploadedFile('file') file: Express.Multer.File,
    @FormField() title?: string,
  ): Promise<DocumentDto> {
    const { userId } = getAuth(request);
    if (title !== undefined && title.length > 200) {
      throw new ValidationError('Request validation failed', [
        { path: 'title', message: 'At most 200 characters' },
      ]);
    }
    const doc = await this.documents.createFromUpload(
      userId,
      file as unknown as StoredUpload,
      title,
    );
    this.setStatus(202);
    return doc;
  }

  /** The user's documents, newest activity first, with current and latest version status. */
  @Get()
  public async list(@Request() request: ExpressRequest): Promise<DocumentDto[]> {
    return this.documents.list(getAuth(request).userId);
  }

  /** One document with all its versions. */
  @Get('{documentId}')
  @Response<ErrorResponse>(404, 'Not found (or not yours)')
  public async get(
    @Request() request: ExpressRequest,
    @Path() documentId: string,
  ): Promise<DocumentDetailDto> {
    return this.documents.get(getAuth(request).userId, documentId);
  }

  /**
   * The searchable chunks of the current version, in reading order.
   * @isInt offset
   * @minimum offset 0
   * @isInt limit
   * @minimum limit 1
   * @maximum limit 200
   */
  @Get('{documentId}/chunks')
  @Response<ErrorResponse>(404, 'Not found (or not yours)')
  public async chunks(
    @Request() request: ExpressRequest,
    @Path() documentId: string,
    @Query() offset = 0,
    @Query() limit = 50,
  ): Promise<ChunkPageDto> {
    return this.documents.chunks(getAuth(request).userId, documentId, offset, limit);
  }

  /**
   * A short-lived signed URL for the original file. Returned as JSON rather than a redirect:
   * the API is called with a bearer token, which a plain browser link cannot send.
   */
  @Get('{documentId}/file')
  @Response<ErrorResponse>(404, 'Not found (or not yours)')
  public async file(
    @Request() request: ExpressRequest,
    @Path() documentId: string,
  ): Promise<FileUrlResponse> {
    const url = await this.documents.fileUrl(getAuth(request).userId, documentId);
    this.setHeader('Cache-Control', 'no-store');
    return { url, expiresInSeconds: SIGNED_URL_SECONDS };
  }
}
