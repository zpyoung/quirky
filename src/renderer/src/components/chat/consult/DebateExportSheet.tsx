import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle
} from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import { destinationTitle } from '../../../../../shared/consult/consult-debate-export-draft'
import { getIntlLocale, translate } from '@/i18n/i18n'
import type { DebateExportDraft, DebateDestination } from './use-consult'

type Field = keyof DebateExportDraft

const MULTILINE_FIELDS: readonly Exclude<Field, 'title'>[] = ['context', 'summary', 'openPoints']

function fieldLabel(field: Field): string {
  switch (field) {
    case 'title':
      return translate('components.chat.consult.exportTitle', 'Title')
    case 'context':
      return translate('components.chat.consult.exportContext', 'Context')
    case 'summary':
      return translate('components.chat.consult.exportSummary', 'Summary')
    case 'openPoints':
      return translate('components.chat.consult.exportOpenPoints', 'Open points')
  }
}

export function DebateExportSheet({
  open,
  destination,
  onOpenChange,
  initial,
  onSave
}: {
  destination: DebateDestination
  open: boolean
  onOpenChange: (open: boolean) => void
  initial: DebateExportDraft
  onSave: (draft: DebateExportDraft) => Promise<boolean>
}): React.JSX.Element {
  const [draft, setDraft] = useState(initial)
  const [saving, setSaving] = useState(false)
  const set = (field: Field, value: string): void => setDraft({ ...draft, [field]: value })
  const submit = async (): Promise<void> => {
    setSaving(true)
    const saved = await onSave({ ...draft, title: draft.title.trim() })
    setSaving(false)
    if (saved) {
      onOpenChange(false)
    }
  }
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (saving) {
          return
        }
        if (next) {
          setDraft(initial)
        }
        onOpenChange(next)
      }}
    >
      <SheetContent
        showCloseButton={false}
        className="w-[min(560px,calc(100vw-1rem))] sm:max-w-[560px]"
      >
        <div className="border-b border-border">
          <SheetHeader className="mr-32">
            <SheetTitle>{destinationTitle(destination, getIntlLocale())}</SheetTitle>
            <SheetDescription className="break-words">
              {destination.pluginKey} · {destination.projectKey}
            </SheetDescription>
          </SheetHeader>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-5 scrollbar-sleek">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="debate-export-title">{fieldLabel('title')}</Label>
            <Input
              id="debate-export-title"
              value={draft.title}
              maxLength={300}
              disabled={saving}
              onChange={(event) => set('title', event.target.value)}
            />
          </div>
          {MULTILINE_FIELDS.map((field) => (
            <div key={field} className="flex flex-col gap-1.5">
              <Label htmlFor={`debate-export-${field}`}>{fieldLabel(field)}</Label>
              <Textarea
                id={`debate-export-${field}`}
                value={draft[field]}
                maxLength={20000}
                rows={field === 'summary' ? 6 : 4}
                disabled={saving}
                onChange={(event) => set(field, event.target.value)}
              />
            </div>
          ))}
        </div>
        <footer className="flex shrink-0 justify-end gap-2 border-t border-border p-4">
          <SheetClose asChild>
            <Button type="button" variant="outline" disabled={saving}>
              {translate('components.chat.consult.cancel', 'Cancel')}
            </Button>
          </SheetClose>
          <Button
            type="button"
            disabled={saving || draft.title.trim() === ''}
            onClick={() => void submit()}
          >
            {saving ? <Loader2 className="animate-spin" aria-hidden /> : null}
            {destinationTitle(destination, getIntlLocale())}
          </Button>
        </footer>
      </SheetContent>
    </Sheet>
  )
}
