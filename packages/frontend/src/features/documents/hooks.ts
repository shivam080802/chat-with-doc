'use client';

import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { documentsApi } from '@/features/documents/api';
import { checkFile, isProcessing } from '@/features/documents/constants';
import { ApiError } from '@/lib/api';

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
export function useUploads({ autoDismiss = true }: { autoDismiss?: boolean } = {}) {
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
            const doc = await documentsApi.upload(file, (progress) => update(key, { progress }));
            update(key, { state: 'done', progress: 1, documentId: doc.id });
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
    [autoDismiss, dismiss, queryClient, update],
  );

  return { items, add, dismiss };
}
