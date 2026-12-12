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
import { translate } from '@/i18n/i18n'
import type { DebateDecisionDraft } from './use-consult'
import { useChatAppearanceScopeProps } from '../chat-appearance-style'

type Field = keyof DebateDecisionDraft

const MULTILINE_FIELDS: readonly Exclude<Field, 'title'>[] = ['context', 'decision', 'consequences']

function fieldLabel(field: Field): string {
  switch (field) {
    case 'title':
      return translate('components.chat.consult.decisionTitle', 'Title')
    case 'context':
      return translate('components.chat.consult.decisionContext', 'Context')
    case 'decision':
      return translate('components.chat.consult.decisionDecision', 'Decision')
    case 'consequences':
      return translate('components.chat.consult.decisionConsequences', 'Consequences')
  }
}

/**
 * Confirms a finished debate as a Quirky decision record: the fields arrive prefilled from the
 * debate's topic, summary and open points, and the owner edits them before filing.
 */
export function SaveDecisionSheet({
  open,
  onOpenChange,
  initial,
  onSave
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  initial: DebateDecisionDraft
  onSave: (draft: DebateDecisionDraft) => Promise<boolean>
}): React.JSX.Element {
  const [draft, setDraft] = useState(initial)
  const scope = useChatAppearanceScopeProps('w-[min(560px,calc(100vw-1rem))] sm:max-w-[560px]')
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
        if (next) {
          setDraft(initial)
        }
        onOpenChange(next)
      }}
    >
      <SheetContent {...scope}>
        <div className="border-b border-border">
          <SheetHeader className="mr-12">
            <SheetTitle>
              {translate('components.chat.consult.saveDecisionTitle', 'Save as decision')}
            </SheetTitle>
            <SheetDescription>
              {translate(
                'components.chat.consult.saveDecisionDescription',
                'Files a decision record in this workspace’s project.'
              )}
            </SheetDescription>
          </SheetHeader>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-5 scrollbar-sleek">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="save-decision-title">{fieldLabel('title')}</Label>
            <Input
              id="save-decision-title"
              value={draft.title}
              disabled={saving}
              onChange={(event) => set('title', event.target.value)}
            />
          </div>
          {MULTILINE_FIELDS.map((field) => (
            <div key={field} className="flex flex-col gap-1.5">
              <Label htmlFor={`save-decision-${field}`}>{fieldLabel(field)}</Label>
              <Textarea
                id={`save-decision-${field}`}
                value={draft[field]}
                rows={field === 'decision' ? 6 : 4}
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
            {translate('components.chat.consult.saveDecision', 'Save decision')}
          </Button>
        </footer>
      </SheetContent>
    </Sheet>
  )
}
