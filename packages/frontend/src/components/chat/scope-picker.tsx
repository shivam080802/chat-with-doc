'use client';

import { ChevronDownIcon, FilesIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useDocuments } from '@/features/documents/hooks';

/** Which documents a conversation searches: all of them, or a chosen few. */
export function ScopePicker({
  value,
  onChange,
  disabled,
}: {
  value: string[] | null;
  onChange: (ids: string[] | null) => void;
  disabled?: boolean;
}) {
  const documents = useDocuments();
  const searchable = (documents.data ?? []).filter((d) => d.currentVersion);
  const selected = new Set(value ?? []);
  const label =
    value === null
      ? 'All documents'
      : value.length === 0
        ? 'No documents (deleted)'
        : value.length === 1
          ? (searchable.find((d) => d.id === value[0])?.title ?? '1 document')
          : `${value.length} documents`;

  const toggle = (id: string, checked: boolean) => {
    const next = new Set(selected);
    if (checked) next.add(id);
    else next.delete(id);
    onChange(next.size ? [...next] : null);
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" disabled={disabled} className="max-w-60">
          <FilesIcon />
          <span className="truncate">{label}</span>
          <ChevronDownIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-80 w-72 overflow-y-auto">
        <DropdownMenuLabel>Search in</DropdownMenuLabel>
        <DropdownMenuCheckboxItem
          checked={value === null}
          onCheckedChange={() => onChange(null)}
          onSelect={(event) => event.preventDefault()}
        >
          All documents
        </DropdownMenuCheckboxItem>
        <DropdownMenuSeparator />
        {documents.isPending ? (
          <p className="px-2 py-1.5 text-sm text-muted-foreground">Loading…</p>
        ) : searchable.length === 0 ? (
          <p className="px-2 py-1.5 text-sm text-muted-foreground">No processed documents yet.</p>
        ) : (
          searchable.map((d) => (
            <DropdownMenuCheckboxItem
              key={d.id}
              checked={selected.has(d.id)}
              onCheckedChange={(checked) => toggle(d.id, checked === true)}
              onSelect={(event) => event.preventDefault()}
            >
              <span className="truncate">{d.title}</span>
            </DropdownMenuCheckboxItem>
          ))
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
