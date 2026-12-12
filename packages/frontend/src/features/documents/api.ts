import { api } from '@/lib/api';
import type { ChunkPage, DocumentDetail, DocumentPreview, DocumentSummary } from '@/lib/types';

/** Uploads and file downloads can be large: no request timeout (the default is 30 s). */
const UPLOAD_TIMEOUT_MS = 0;
/** A reading view parses the file on request; the server gives up after 60 s. */
const PREVIEW_TIMEOUT_MS = 75_000;

export const documentsApi = {
  list: () => api.get<DocumentSummary[]>('/documents').then((res) => res.data),

  get: (id: string) => api.get<DocumentDetail>(`/documents/${id}`).then((res) => res.data),

  chunks: (id: string, offset: number, limit: number) =>
    api
      .get<ChunkPage>(`/documents/${id}/chunks`, { params: { offset, limit } })
      .then((res) => res.data),

  /** Signed link to an original file: the given version, else the current one. */
  fileUrl: (id: string, versionId?: string) =>
    api
      .get<{ url: string; expiresInSeconds: number }>(`/documents/${id}/file`, {
        params: versionId ? { versionId } : undefined,
      })
      .then((res) => res.data.url),

  /** How to show a version in the app: the file itself (PDF) or a reading view. */
  preview: (id: string, versionId?: string) =>
    api
      .get<DocumentPreview>(`/documents/${id}/preview`, {
        params: versionId ? { versionId } : undefined,
        timeout: PREVIEW_TIMEOUT_MS,
      })
      .then((res) => res.data),

  /** The original file's bytes, through the API (no third-party origin in the viewer). */
  content: (id: string, versionId?: string, signal?: AbortSignal) =>
    api
      .get<Blob>(`/documents/${id}/content`, {
        params: versionId ? { versionId } : undefined,
        responseType: 'blob',
        timeout: UPLOAD_TIMEOUT_MS,
        signal,
      })
      .then((res) => res.data),

  /** Permanent: versions, extracted content and files. */
  remove: (id: string) => api.delete(`/documents/${id}`).then(() => undefined),

  /** Uploads a file; with `documentId` it becomes a new version of that document. */
  upload: (
    file: File,
    onProgress?: (fraction: number) => void,
    signal?: AbortSignal,
    documentId?: string,
  ) => {
    const body = new FormData();
    body.append('file', file);
    return api
      .post<DocumentSummary>(
        documentId ? `/documents/${documentId}/versions` : '/documents',
        body,
        {
          timeout: UPLOAD_TIMEOUT_MS,
          signal,
          onUploadProgress: (event) => {
            if (event.total) onProgress?.(event.loaded / event.total);
          },
        },
      )
      .then((res) => res.data);
  },
};
