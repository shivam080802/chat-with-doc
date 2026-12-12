'use client';

import { Trash2Icon } from 'lucide-react';
import { toast } from 'sonner';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { useDeleteDocument } from '@/features/documents/hooks';

/** Permanent delete, behind an explicit confirmation that says so. */
export function DeleteDocumentButton({
  documentId,
  title,
  compact = false,
  onDeleted,
}: {
  documentId: string;
  title: string;
  /** Icon-only trigger (lists). */
  compact?: boolean;
  onDeleted?: () => void;
}) {
  const remove = useDeleteDocument();
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        {compact ? (
          <Button variant="ghost" size="icon-sm" aria-label={`Delete ${title}`}>
            <Trash2Icon />
          </Button>
        ) : (
          <Button variant="outline" size="sm" disabled={remove.isPending}>
            <Trash2Icon />
            Delete
          </Button>
        )}
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete “{title}”?</AlertDialogTitle>
          <AlertDialogDescription>
            This permanently deletes the document, all its versions and everything extracted from
            it. It can no longer be used for answers, and sources in earlier answers show as
            removed. This cannot be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            onClick={() =>
              remove.mutate(documentId, {
                onSuccess: () => {
                  toast.success(`Deleted “${title}”`);
                  onDeleted?.();
                },
                onError: (error) => toast.error(error.message),
              })
            }
          >
            Delete permanently
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
