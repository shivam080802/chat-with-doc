import { Badge } from '@/components/ui/badge';
import type { DocumentStatus } from '@/lib/types';

const config: Record<
  DocumentStatus,
  { label: string; variant: 'default' | 'secondary' | 'destructive' | 'outline' }
> = {
  uploaded: { label: 'Queued', variant: 'secondary' },
  parsing: { label: 'Processing', variant: 'secondary' },
  embedding: { label: 'Processing', variant: 'secondary' },
  ready: { label: 'Ready', variant: 'default' },
  failed: { label: 'Failed', variant: 'destructive' },
};

export function StatusBadge({ status }: { status: DocumentStatus }) {
  const { label, variant } = config[status];
  return <Badge variant={variant}>{label}</Badge>;
}
