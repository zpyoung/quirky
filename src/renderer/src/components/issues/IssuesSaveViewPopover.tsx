import { useState } from 'react'
import { Plus } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

/** Names the current filters and saves them as a view everyone on this project sees. */
export function IssuesSaveViewPopover({
  disabled,
  onSave
}: {
  disabled: boolean
  onSave: (name: string) => Promise<void>
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)

  const submit = async (): Promise<void> => {
    const trimmed = name.trim()
    if (!trimmed) {
      return
    }
    try {
      await onSave(trimmed)
      setName('')
      setError(null)
      setOpen(false)
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError))
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="xs" disabled={disabled} className="w-full justify-start">
          <Plus />
          {translate('issues.views.saveCurrent', 'Save current view')}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64">
        <div className="flex flex-col gap-2">
          <Input
            value={name}
            maxLength={80}
            autoFocus
            placeholder={translate('issues.views.namePlaceholder', 'View name')}
            aria-label={translate('issues.views.nameLabel', 'View name')}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                void submit()
              }
            }}
          />
          {error ? <p className="text-xs text-destructive">{error}</p> : null}
          <Button size="sm" disabled={!name.trim()} onClick={() => void submit()}>
            {translate('issues.views.save', 'Save view')}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
