import { useCallback, type Ref } from 'react'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { ImeInput } from '@/lib/ime-text-field'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'

/** The floating find bar for page-like surfaces (web pages, PDFs); the caller owns the search. */
export function FindInPageBar({
  inputRef,
  query,
  onQueryChange,
  matches,
  onFindPrevious,
  onFindNext,
  onClose
}: {
  inputRef: Ref<HTMLInputElement>
  query: string
  onQueryChange: (query: string) => void
  /** null hides the count, for a search that has no answer yet. */
  matches: { active: number; total: number } | null
  onFindPrevious: () => void
  onFindNext: () => void
  onClose: () => void
}): React.JSX.Element {
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      e.stopPropagation()
      if (e.key === 'Escape') {
        onClose()
      } else if (e.key === 'Enter' && e.shiftKey) {
        onFindPrevious()
      } else if (e.key === 'Enter') {
        onFindNext()
      }
    },
    [onClose, onFindNext, onFindPrevious]
  )

  return (
    <div
      className="absolute top-2 right-2 z-50 flex items-center gap-1 rounded-lg border border-border bg-popover/95 px-2 py-1 shadow-lg backdrop-blur-sm"
      style={{ width: 300 }}
      onKeyDown={handleKeyDown}
    >
      <ImeInput
        ref={inputRef}
        type="text"
        value={query}
        onChange={(e) => onQueryChange(e.target.value)}
        placeholder={translate('auto.components.editor.PdfFind.2fc3ba0ea8', 'Find in page...')}
        className="min-w-0 flex-1 border-none bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
      />
      {query && matches ? (
        <span className="shrink-0 text-xs text-muted-foreground">
          {matches.total > 0
            ? translate('auto.components.editor.PdfFind.db56fcd6d2', '{{value0}} of {{value1}}', {
                value0: matches.active,
                value1: matches.total
              })
            : translate('auto.components.editor.PdfFind.d080ab37d6', 'No matches')}
        </span>
      ) : null}
      <div className="mx-0.5 h-4 w-px bg-border" />
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        onClick={onFindPrevious}
        className="shrink-0"
        title={translate('auto.components.editor.PdfFind.30de726ad0', 'Previous match')}
      >
        <ChevronUp size={14} />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        onClick={onFindNext}
        className="shrink-0"
        title={translate('auto.components.editor.PdfFind.eeba2547a1', 'Next match')}
      >
        <ChevronDown size={14} />
      </Button>
      <div className="mx-0.5 h-4 w-px bg-border" />
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        onClick={onClose}
        className="shrink-0"
        title={translate('auto.components.editor.PdfFind.cd65b1d6b0', 'Close')}
      >
        <X size={14} />
      </Button>
    </div>
  )
}
