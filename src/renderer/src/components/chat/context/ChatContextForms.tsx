import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { translate } from '@/i18n/i18n'
import { createBrowserUuid } from '@/lib/browser-uuid'
import {
  CHAT_CONTEXT_LIMITS,
  CHAT_CONTEXT_SCOPES,
  chatContextSourceSchema,
  type ChatContextInspection
} from '../../../../../shared/chat-context/chat-context'
import { scopeWords, sectionWords } from './chat-context-words'
import type { ChatContextController } from './use-chat-context'

type Changes = Pick<ChatContextController, 'changing' | 'change'>

const PIN_SECTIONS = ['working', 'evidence', 'project'] as const

/** The chat's goal and acceptance criteria. Saving starts a new goal in place of the old one. */
export function ChatContextGoalForm({
  goal,
  changing,
  change
}: { goal: ChatContextInspection['goal'] } & Changes): React.JSX.Element {
  const [text, setText] = useState(goal?.text ?? '')
  const next = text.trim()
  const saved = next === (goal?.text ?? '')
  return (
    <form
      className="space-y-1.5"
      onSubmit={(event) => {
        event.preventDefault()
        void change({ kind: 'goal', id: createBrowserUuid(), text: next === '' ? null : next })
      }}
    >
      <Label htmlFor="chat-context-goal">{sectionWords('goal')}</Label>
      <Textarea
        id="chat-context-goal"
        rows={3}
        maxLength={CHAT_CONTEXT_LIMITS.textBytes}
        value={text}
        placeholder={translate(
          'components.chat.context.goalPlaceholder',
          'What this chat should achieve, and how you’ll know it’s done'
        )}
        onChange={(event) => setText(event.target.value)}
      />
      <div className="flex justify-end">
        <Button type="submit" variant="outline" size="xs" disabled={changing || saved}>
          {next === '' && goal
            ? translate('components.chat.context.goalClear', 'Clear goal')
            : translate('components.chat.context.goalSave', 'Save goal')}
        </Button>
      </div>
    </form>
  )
}

export function ChatContextPinForm({
  hasGoal,
  changing,
  change
}: { hasGoal: boolean } & Changes): React.JSX.Element {
  const [text, setText] = useState('')
  const [section, setSection] = useState<(typeof PIN_SECTIONS)[number]>('working')
  const [scope, setScope] = useState<(typeof CHAT_CONTEXT_SCOPES)[number]>('chat')
  const [required, setRequired] = useState(false)
  const [sourceLabel, setSourceLabel] = useState('')
  const [sourceUrl, setSourceUrl] = useState('')
  const link = sourceUrl.trim()
  const hasSource = sourceLabel.trim() !== '' || link !== ''
  const source = chatContextSourceSchema.safeParse({
    label: sourceLabel.trim() || link.slice(0, CHAT_CONTEXT_LIMITS.sourceLabel),
    ...(link === '' ? {} : { url: link })
  })
  const linkWrong = hasSource && !source.success

  const pin = async (): Promise<void> => {
    const took = await change({
      kind: 'pin',
      id: createBrowserUuid(),
      text: text.trim(),
      section,
      scope,
      required,
      ...(hasSource && source.success ? { source: source.data } : {})
    })
    if (took) {
      setText('')
      setSourceLabel('')
      setSourceUrl('')
      setRequired(false)
    }
  }

  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault()
        void pin()
      }}
    >
      <Label htmlFor="chat-context-pin">
        {translate('components.chat.context.newPin', 'New pin')}
      </Label>
      <Textarea
        id="chat-context-pin"
        rows={3}
        maxLength={CHAT_CONTEXT_LIMITS.textBytes}
        value={text}
        placeholder={translate(
          'components.chat.context.pinPlaceholder',
          'A constraint or fact the agent should always have'
        )}
        onChange={(event) => setText(event.target.value)}
      />
      <div className="grid grid-cols-2 gap-2">
        <Select
          value={section}
          onValueChange={(value) =>
            setSection(PIN_SECTIONS.find((known) => known === value) ?? section)
          }
        >
          <SelectTrigger
            size="sm"
            className="w-full"
            aria-label={translate('components.chat.context.kind', 'Kind')}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PIN_SECTIONS.map((value) => (
              <SelectItem key={value} value={value}>
                {sectionWords(value)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={scope}
          onValueChange={(value) =>
            setScope(CHAT_CONTEXT_SCOPES.find((known) => known === value) ?? scope)
          }
        >
          <SelectTrigger
            size="sm"
            className="w-full"
            aria-label={translate('components.chat.context.scope', 'Applies to')}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {CHAT_CONTEXT_SCOPES.map((value) => (
              <SelectItem key={value} value={value} disabled={value === 'objective' && !hasGoal}>
                {scopeWords(value)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Input
          value={sourceLabel}
          maxLength={CHAT_CONTEXT_LIMITS.sourceLabel}
          aria-label={translate('components.chat.context.sourceName', 'Source name (optional)')}
          placeholder={translate('components.chat.context.sourceName', 'Source name (optional)')}
          onChange={(event) => setSourceLabel(event.target.value)}
        />
        <Input
          type="url"
          value={sourceUrl}
          maxLength={CHAT_CONTEXT_LIMITS.sourceUrl}
          aria-invalid={linkWrong}
          aria-label={translate('components.chat.context.sourceLink', 'Source link (optional)')}
          placeholder={translate('components.chat.context.sourceLink', 'Source link (optional)')}
          onChange={(event) => setSourceUrl(event.target.value)}
        />
      </div>
      <div className="flex items-center justify-between gap-2">
        <Label className="text-xs font-normal">
          <Checkbox checked={required} onCheckedChange={(next) => setRequired(next === true)} />
          {translate(
            'components.chat.context.requiredLabel',
            'Required: send it even over the limit'
          )}
        </Label>
        <Button type="submit" size="xs" disabled={changing || text.trim() === '' || linkWrong}>
          {translate('components.chat.context.pin', 'Pin')}
        </Button>
      </div>
    </form>
  )
}
