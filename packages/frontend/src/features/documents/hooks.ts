'use client';

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { documentsApi } from '@/features/documents/api';
import { checkFile, isProcessing } from '@/features/documents/constants';
import { ApiError } from '@/lib/api';
import type { DocumentSummary } from '@/lib/types';

export const documentsKey = ['documents'] as const;
export const documentKey = (id: string) => ['documents', id] as const;

/** How often lists refresh while something is still processing. Idle lists do not poll. */
const POLL_MS = 2_000;
const CHUNK_PAGE = 50;

export function useDocuments() {
  return useQuery({
    queryKey: documentsKey,
    queryFn: documentsApi.list,
    refetchInterval: (query) =>
      query.state.data?.some((d) => isProcessing(d.latestVersion.status)) ? POLL_MS : false,
  });
}

export function useDocument(id: string) {
  return useQuery({
    queryKey: documentKey(id),
    queryFn: () => documentsApi.get(id),
    refetchInterval: (query) =>
      query.state.data && isProcessing(query.state.data.latestVersion.status) ? POLL_MS : false,
  });
}

/** The current version's chunks, a page at a time. Keyed by version so a new one reloads. */
export function useDocumentChunks(id: string, versionId: string | null) {
  return useInfiniteQuery({
    queryKey: [...documentKey(id), 'chunks', versionId],
    queryFn: ({ pageParam }) => documentsApi.chunks(id, pageParam, CHUNK_PAGE),
    initialPageParam: 0,
    getNextPageParam: (last) =>
      last.offset + last.items.length < last.total ? last.offset + last.items.length : undefined,
    enabled: versionId !== null,
  });
}

/** How a version is shown in the app. Parsed on request, so cached for the session. */
export function useDocumentPreview(id: string, versionId: string | null) {
  return useQuery({
    queryKey: [...documentKey(id), 'preview', versionId],
    queryFn: () => documentsApi.preview(id, versionId ?? undefined),
    enabled: versionId !== null,
    staleTime: Infinity,
    retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 2,
  });
}

/** The original file as a blob, for the browser's own viewer. Not kept after the view closes. */
export function useDocumentFile(id: string, versionId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: [...documentKey(id), 'content', versionId],
    queryFn: ({ signal }) => documentsApi.content(id, versionId ?? undefined, signal),
    enabled: enabled && versionId !== null,
    staleTime: Infinity,
    gcTime: 0,
    retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 2,
  });
}

export interface UploadItem {
  key: string;
  name: string;
  /** 0..1 of the bytes sent. */
  progress: number;
  state: 'queued' | 'uploading' | 'done' | 'error';
  error?: string;
  /** The created document, or the existing one when the file was a duplicate. */
  documentId?: string;
}

const DONE_VISIBLE_MS = 4_000;

/**
 * Uploads files one after another (the API limits how many files a user can have processing
 * at once) with per-file progress. Finished uploads refresh the document list; with
 * `autoDismiss` they disappear after a moment. Failures stay until dismissed.
 */
export function useUploads({
  autoDismiss = true,
  documentId,
}: {
  autoDismiss?: boolean;
  /** Upload new versions of this document instead of new documents. */
  documentId?: string;
} = {}) {
  const queryClient = useQueryClient();
  const [items, setItems] = useState<UploadItem[]>([]);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach(clearTimeout);
  }, []);

  const update = useCallback((key: string, patch: Partial<UploadItem>) => {
    setItems((prev) => prev.map((item) => (item.key === key ? { ...item, ...patch } : item)));
  }, []);

  const dismiss = useCallback((key: string) => {
    setItems((prev) => prev.filter((item) => item.key !== key));
  }, []);

  const add = useCallback(
    (files: File[]) => {
      for (const file of files) {
        const key = crypto.randomUUID();
        const problem = checkFile(file);
        setItems((prev) => [
          ...prev,
          {
            key,
            name: file.name,
            progress: 0,
            state: problem ? 'error' : 'queued',
            error: problem ?? undefined,
          },
        ]);
        if (problem) continue;

        chain.current = chain.current.then(async () => {
          update(key, { state: 'uploading' });
          try {
            const doc = await documentsApi.upload(
              file,
              (progress) => update(key, { progress }),
              undefined,
              documentId,
            );
            update(key, { state: 'done', progress: 1, documentId: doc.id });
            const versionNo = doc.latestVersion.versionNo;
            if (versionNo > 1) {
              // A new version replaces the current one for answers once it is processed.
              toast.success(`Uploaded as version ${versionNo} of “${doc.title}”`, {
                description: 'It is used for answers as soon as it is processed.',
              });
            }
            void queryClient.invalidateQueries({ queryKey: documentKey(doc.id) });
            if (autoDismiss) timers.current.push(setTimeout(() => dismiss(key), DONE_VISIBLE_MS));
          } catch (error) {
            const apiError = error instanceof ApiError ? error : null;
            const existing = (apiError?.details as { documentId?: string } | undefined)?.documentId;
            update(key, {
              state: 'error',
              error: apiError?.message ?? 'Upload failed.',
              documentId: existing,
            });
          } finally {
            await queryClient.invalidateQueries({ queryKey: documentsKey });
          }
        });
      }
    },
    [autoDismiss, dismiss, documentId, queryClient, update],
  );

  return { items, add, dismiss };
}

/** Deletes a document permanently and forgets everything cached about it. */
export function useDeleteDocument() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: documentsApi.remove,
    onSuccess: (_, id) => {
      queryClient.setQueryData<DocumentSummary[]>(documentsKey, (list) =>
        list?.filter((d) => d.id !== id),
      );
      queryClient.removeQueries({ queryKey: documentKey(id) });
      // Conversation scopes and citations that pointed at it have changed.
      void queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
  });
}
