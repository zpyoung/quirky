import { useEffect, useState } from 'react'
import { ArrowRightLeft, ChevronRight } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'
import { translate } from '@/i18n/i18n'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session-journal-types'
import type { AgentJournalSwitchItem } from '../../../../../shared/agent-session-switch-item'
import type { RenderItemOf } from '../chat-turns'
import { modeLabel } from './ModeMarkerRow'
import { useChatExecutionHostId } from './use-chat-execution-host-id'

type SentHandoff = Extract<AgentJournalSwitchItem['handoff'], { state: 'sent' }>

const ROW_CLASS = 'flex items-start gap-2 text-xs text-chat-foreground-faint'

function tokenWords(tokens: number): string {
  if (tokens < 1000) {
    return String(tokens)
  }
  const thousands = tokens / 1000
  return `${thousands >= 10 ? Math.round(thousands) : Math.round(thousands * 10) / 10}k`
}

function turnWords(count: number): string {
  return count === 1
    ? translate('components.chat.turn.switchTurnOne', '{{count}} turn', { count })
    : translate('components.chat.turn.switchTurnMany', '{{count}} turns', { count })
}

function freshReasonWords(
  reason: Extract<AgentJournalSwitchItem['handoff'], { state: 'fresh-fallback' }>['reason'],
  to: string
): string {
  switch (reason) {
    case 'not-resumable':
      return translate(
        'components.chat.turn.switchFreshNotResumable',
        "{{to}}'s earlier session can't be resumed",
        { to }
      )
    case 'account-gone':
      return translate(
        'components.chat.turn.switchFreshAccountGone',
        "{{to}}'s earlier account is gone",
        { to }
      )
    case 'catch-up-too-large':
      return translate(
        'components.chat.turn.switchFreshTooLarge',
        'the catch-up was too large for {{to}}',
        { to }
      )
  }
}

/** One line saying where the chat moved and what the new harness was given. */
function switchSummary(body: AgentJournalSwitchItem, executionHostId: string | undefined): string {
  const from = structuredAgentLabel(body.fromAgent, executionHostId)
  const to = structuredAgentLabel(body.toAgent, executionHostId)
  const head = translate('components.chat.turn.switchedHead', 'Switched {{from}} → {{to}}', {
    from,
    to
  })
  const { handoff } = body
  if (handoff.state === 'pending') {
    return translate(
      'components.chat.turn.switchPending',
      '{{head}} · handoff goes with your next message',
      { head }
    )
  }
  if (handoff.state === 'fresh-fallback') {
    return translate(
      'components.chat.turn.switchFresh',
      '{{head}} · started a fresh {{to}} session: {{reason}}',
      { head, to, reason: freshReasonWords(handoff.reason, to) }
    )
  }
  if (body.resumed) {
    const count = handoff.turnsIncluded
    return count === 1
      ? translate(
          'components.chat.turn.switchResumedOne',
          "{{head}} · resumed {{to}}'s session, handed over {{count}} {{from}} turn",
          { head, to, from, count }
        )
      : translate(
          'components.chat.turn.switchResumedMany',
          "{{head}} · resumed {{to}}'s session, handed over {{count}} {{from}} turns",
          { head, to, from, count }
        )
  }
  if (handoff.turnsIncluded < handoff.turnsTotal) {
    return translate(
      'components.chat.turn.switchTrimmed',
      '{{head}} · handed over {{included}} of {{total}} turns ({{tokens}} tokens)',
      {
        head,
        included: handoff.turnsIncluded,
        total: handoff.turnsTotal,
        tokens: tokenWords(handoff.tokens)
      }
    )
  }
  return translate(
    'components.chat.turn.switchHandedOver',
    '{{head}} · handed over {{turns}} ({{tokens}} tokens)',
    { head, turns: turnWords(handoff.turnsIncluded), tokens: tokenWords(handoff.tokens) }
  )
}

function permissionNote(
  body: AgentJournalSwitchItem,
  executionHostId: string | undefined
): string | null {
  if (!body.permission) {
    return null
  }
  return translate(
    'components.chat.turn.switchPermissionNote',
    'Permission is now {{to}}: {{agent}} has no {{from}}.',
    {
      to: modeLabel(body.permission.to).toLowerCase(),
      from: modeLabel(body.permission.from).toLowerCase(),
      agent: structuredAgentLabel(body.toAgent, executionHostId)
    }
  )
}

/** The handoff as the host sent it: the wire copy, then the whole text when the wire copy was cut. */
function useHandoffText(
  item: RenderItemOf<'switch'>,
  handoff: SentHandoff,
  expanded: boolean,
  readFullItem: (itemId: string) => Promise<AgentJournalRenderItem | null>
): { text: string; state: 'whole' | 'loading' | 'cut' } {
  const cut = item.shortened === true || handoff.text.truncated
  const [full, setFull] = useState<{ itemId: string; text: string | null } | null>(null)
  const fetched = full?.itemId === item.itemId ? full : null
  useEffect(() => {
    if (!expanded || !cut || fetched) {
      return
    }
    let stale = false
    readFullItem(item.itemId)
      .then((read) => {
        const body = read?.body
        const text =
          body?.kind === 'switch' && body.handoff.state === 'sent' ? body.handoff.text : null
        return text && !text.truncated ? text.head : null
      })
      .catch(() => null)
      .then((text) => {
        if (!stale) {
          setFull({ itemId: item.itemId, text })
        }
      })
    return () => {
      stale = true
    }
  }, [cut, expanded, fetched, item.itemId, readFullItem])
  if (!cut) {
    return { text: handoff.text.head, state: 'whole' }
  }
  if (!fetched) {
    return { text: handoff.text.head, state: 'loading' }
  }
  return fetched.text === null
    ? { text: handoff.text.head, state: 'cut' }
    : { text: fetched.text, state: 'whole' }
}

function HandoffBody({
  item,
  handoff,
  expanded,
  readFullItem
}: {
  item: RenderItemOf<'switch'>
  handoff: SentHandoff
  expanded: boolean
  readFullItem: (itemId: string) => Promise<AgentJournalRenderItem | null>
}): React.JSX.Element {
  const { text, state } = useHandoffText(item, handoff, expanded, readFullItem)
  return (
    <div className="mt-1 flex flex-col gap-1 pl-5.5">
      <pre
        data-switch-handoff=""
        className="max-h-80 overflow-auto rounded-md border border-border bg-chat-code-surface px-3 py-2 font-mono text-chat-code whitespace-pre-wrap text-foreground scrollbar-sleek [overflow-wrap:anywhere]"
      >
        {text}
      </pre>
      {state === 'loading' ? (
        <p role="status" className="text-xs text-chat-foreground-faint">
          {translate('components.chat.turn.switchHandoffLoading', 'Loading the whole handoff…')}
        </p>
      ) : null}
      {state === 'cut' ? (
        <p role="status" className="text-xs text-chat-foreground-faint">
          {translate(
            'components.chat.turn.switchHandoffCut',
            'Showing the start of the handoff. The whole text could not be loaded.'
          )}
        </p>
      ) : null}
    </div>
  )
}

/**
 * Where the chat changed harness: one line that says what the new harness was given, opening to the
 * exact handoff text once it has been sent, with a note under it when the permission mode moved.
 * `readFullItem` reads the item whole, for a handoff the wire copy cut short.
 */
export function SwitchRow({
  item,
  readFullItem
}: {
  item: RenderItemOf<'switch'>
  readFullItem: (itemId: string) => Promise<AgentJournalRenderItem | null>
}): React.JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const executionHostId = useChatExecutionHostId()
  const { body } = item
  const summary = switchSummary(body, executionHostId)
  const note = permissionNote(body, executionHostId)
  return (
    <div className="flex flex-col gap-1" data-chat-row="switch">
      {body.handoff.state === 'sent' ? (
        <Collapsible open={expanded} onOpenChange={setExpanded}>
          <CollapsibleTrigger className="group flex w-full items-start gap-2 rounded-md text-left text-xs text-chat-foreground-faint hover:bg-accent/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
            <ArrowRightLeft className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{summary}</span>
            <ChevronRight
              className="mt-0.5 size-3.5 shrink-0 transition-transform group-data-[state=open]:rotate-90 motion-reduce:transition-none"
              aria-hidden="true"
            />
          </CollapsibleTrigger>
          <CollapsibleContent animation="height">
            <HandoffBody
              item={item}
              handoff={body.handoff}
              expanded={expanded}
              readFullItem={readFullItem}
            />
          </CollapsibleContent>
        </Collapsible>
      ) : (
        <div role="status" className={ROW_CLASS}>
          <ArrowRightLeft className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 [overflow-wrap:anywhere]">{summary}</span>
        </div>
      )}
      {note ? <p className="pl-5.5 text-xs text-chat-foreground-faint">{note}</p> : null}
    </div>
  )
}
