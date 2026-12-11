import { PaperclipIcon, SendIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';

interface ComposerProps {
  /** Phase 4 enables sending; Phase 2 enables attaching files. */
  disabled?: boolean;
}

export function Composer({ disabled = true }: ComposerProps) {
  return (
    <div className="border-t p-3">
      <div className="flex items-end gap-2">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          disabled={disabled}
          aria-label="Upload a document"
        >
          <PaperclipIcon />
        </Button>
        <Textarea
          aria-label="Message"
          placeholder="Ask about your documents…"
          rows={1}
          disabled={disabled}
          className="min-h-9 resize-none"
        />
        <Button type="button" size="icon" disabled={disabled} aria-label="Send message">
          <SendIcon />
        </Button>
      </div>
    </div>
  );
}
