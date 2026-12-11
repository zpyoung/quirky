import { useState } from 'react'
import { ChevronRight, Sparkles } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { translate } from '@/i18n/i18n'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import type { RenderItemOf } from '../chat-turns'
import { SkillFileDialog } from './SkillFileDialog'

/**
 * Records that a skill ran, whichever engine ran it and whether the owner picked it or the agent
 * chose it. Opening the row shows the skill's SKILL.md from the chat's host.
 */
export function SkillUseRow({
  item,
  sessionId,
  target
}: {
  item: RenderItemOf<'skill-use'>
  sessionId: string
  target: RuntimeClientTarget
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const { name, path, source, origin } = item.body
  return (
    <div data-chat-row="skill-use" data-skill-origin={origin}>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="group flex w-full items-center gap-2 rounded-md text-left text-xs text-chat-foreground-faint hover:bg-accent/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <Sparkles className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 truncate">
          {translate('components.chat.turn.skillUsed', 'Used skill')}{' '}
          <span data-chat-find-field="name" className="font-medium text-chat-foreground">
            {name}
          </span>
        </span>
        {source ? <Badge variant="secondary">{source.label}</Badge> : null}
        {origin === 'agent' ? (
          <span className="shrink-0">
            {translate('components.chat.turn.skillAgentChoice', "agent's choice")}
          </span>
        ) : null}
        <ChevronRight className="ml-auto size-3.5 shrink-0" aria-hidden="true" />
      </button>
      {open ? (
        <SkillFileDialog
          sessionId={sessionId}
          target={target}
          name={name}
          path={path}
          source={source}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </div>
  )
}
